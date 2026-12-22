/**
 * Live scenario: the Invocation_Store holds, serves and de-duplicates a record written by the
 * deployed Enrichment_Lambda.
 *
 * Opt-in only (`HECATON_LIVE=1 pnpm test:live`). The guard in global-setup runs before any AWS
 * call, so without the switch this file never reaches a test body. The Lambda is invoked
 * directly with a fixture payload, so there is no Bedrock call and no model spend: the only
 * cost is DynamoDB and Lambda use at test volume (MAX_HARNESS_INVOCATIONS does not apply).
 *
 * Every assertion runs inside the single test body. Global teardown starts only after all test
 * files finish, so nothing asserted here can be skipped by the teardown (Requirement 14.5).
 *
 * The delivery lag and the record count per invocation are printed and never asserted. They are
 * the first measured inputs of the Sizing_Formula.
 */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DynamoDBClient, GetItemCommand, QueryCommand } from '@aws-sdk/client-dynamodb';
import type { AttributeValue } from '@aws-sdk/client-dynamodb';
import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import { encodeSubscriptionPayload } from '@hecaton/api';
import {
  deriveEnrichedInvocation,
  INVOCATION_STORE_ATTRIBUTES,
  INVOCATION_STORE_INDEXES,
  NamingGenerator,
  RawInvocationRecordSchema,
  TELEMETRY_LIMITS,
} from '@hecaton/core';
import type { EnrichedInvocation } from '@hecaton/core';
import { describe, expect, inject, it } from 'vitest';
import { CDK_PACKAGE_DIR } from '../support/synth.js';

interface Seed {
  configName: string;
  modelBindings: { modelId: string; label: string }[];
}
interface FleetAgent {
  agentId: string;
  configName: string;
}

const LOOKUP_TIMEOUT_MS = 30_000;
const LOOKUP_INTERVAL_MS = 2_000;
const WINDOW_MARGIN_MS = 60_000;
const SECONDS_PER_DAY = 86_400;
const FIXTURE_PATH = join(
  CDK_PACKAGE_DIR,
  '..',
  '..',
  '.kiro',
  'specs',
  'phase-2-telemetry-pipeline',
  'spike',
  'fixtures',
  'plain-invocation.json',
);
/** Content_Fields text in the fixture; none may reach the store or the API bodies. */
const CONTENT_SENTINELS = [
  'synthetic user prompt',
  'synthetic system prompt',
  'synthetic completion',
];

const ctx = inject('liveContext');
const { stage, region, account } = ctx;
const naming = new NamingGenerator(stage);
const seed = JSON.parse(
  readFileSync(
    join(CDK_PACKAGE_DIR, 'lib', 'config', 'seeds', 'example-agentcore-managed.json'),
    'utf-8',
  ),
) as Seed;
const configName = seed.configName;
const binding = seed.modelBindings[0];

const agentStackPurpose = `AgentConfig-${configName
  .split('-')
  .map((s) => s.charAt(0).toUpperCase() + s.slice(1))
  .join('')}`;

function output(stackPurpose: string, key: string): string {
  const stackName = naming.stackName(stackPurpose);
  const value = ctx.outputs[stackName]?.[key];
  if (value === undefined) {
    throw new Error(
      `Output ${key} missing from stack ${stackName}. Stacks: ${Object.keys(ctx.outputs).join(', ')}`,
    );
  }
  return value;
}

/** Resolves the API key value with the AWS CLI. The value is never logged. */
function resolveApiKey(keyId: string): string {
  const out = execFileSync(
    'aws',
    [
      'apigateway',
      'get-api-key',
      '--api-key',
      keyId,
      '--include-value',
      '--query',
      'value',
      '--output',
      'text',
      '--region',
      region,
    ],
    { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'], shell: false },
  );
  return out.trim();
}

let apiBaseUrl = '';
let apiKey = '';

interface HttpResult {
  status: number;
  text: string;
  body: unknown;
}

/** Returns the status, raw text and parsed body without throwing. */
async function get(path: string): Promise<HttpResult> {
  const response = await fetch(`${apiBaseUrl}${path}`, {
    method: 'GET',
    headers: { 'x-api-key': apiKey },
  });
  const text = await response.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text) as unknown;
  } catch {
    // Keep the raw text.
  }
  return { status: response.status, text, body };
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

interface Envelope<T> {
  data: T;
}
interface PageData {
  records: EnrichedInvocation[];
  nextCursor: string | null;
}

async function readWindow(occurredAt: string): Promise<{ result: HttpResult; page: PageData }> {
  const center = new Date(occurredAt).getTime();
  const params = new URLSearchParams({
    configName,
    from: new Date(center - WINDOW_MARGIN_MS).toISOString(),
    to: new Date(center + WINDOW_MARGIN_MS).toISOString(),
  });
  const result = await get(`invocations?${params.toString()}`);
  expect(result.status).toBe(200);
  return { result, page: (result.body as Envelope<PageData>).data };
}

/** Polls the Request_Lookup (an eventually consistent index) until it returns the record. */
async function pollLookup(requestId: string): Promise<HttpResult> {
  const deadline = Date.now() + LOOKUP_TIMEOUT_MS;
  for (;;) {
    const result = await get(`invocations/${encodeURIComponent(requestId)}`);
    if (result.status === 200) return result;
    if (Date.now() > deadline) {
      throw new Error(
        `Request lookup did not return the record within ${String(LOOKUP_TIMEOUT_MS)} ms ` +
          `(last status ${String(result.status)}).`,
      );
    }
    await sleep(LOOKUP_INTERVAL_MS);
  }
}

function stringAttribute(item: Record<string, AttributeValue>, name: string): string {
  const value = item[name]?.S;
  if (value === undefined) throw new Error(`Item attribute ${name} is missing or not a String.`);
  return value;
}

describe('invocation store (live)', () => {
  it('stores, serves and de-duplicates a record written by the Enrichment_Lambda', async () => {
    if (binding === undefined) throw new Error('The itest seed has no model binding.');

    const lambda = new LambdaClient({ region });
    const dynamo = new DynamoDBClient({ region });
    const tableName = output('SharedInfra', 'InvocationStoreTableName');
    const url = output('SharedInfra', 'ApiGatewayUrl');
    apiBaseUrl = url.endsWith('/') ? url : `${url}/`;
    apiKey = resolveApiKey(output('SharedInfra', 'ApiKeyValue'));

    // The registry resolves the profile to the agent. Read the agent id the same way operators do.
    const fleet = await get('fleet');
    expect(fleet.status).toBe(200);
    const agent = (fleet.body as Envelope<FleetAgent[]>).data.find(
      (a) => a.configName === configName,
    );
    if (agent === undefined) throw new Error(`Agent ${configName} not found in fleet state.`);
    const profileEntityId = output(
      agentStackPurpose,
      // `cdk deploy --outputs-file` keys use the logical ID, which CDK strips to alphanumerics.
      `ProfileEntityId${binding.label.replace(/[^A-Za-z0-9]/g, '')}`,
    );

    // Step 1. A raw record inside the Hot_Window, unique to this run, at second precision.
    const requestId = randomUUID();
    const occurredAt = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
    const fixture = JSON.parse(readFileSync(FIXTURE_PATH, 'utf-8')) as Record<string, unknown>;
    const record = {
      ...fixture,
      accountId: account,
      region,
      requestId,
      timestamp: occurredAt,
      modelId: `arn:aws:bedrock:${region}:${account}:application-inference-profile/${profileEntityId}`,
    };
    const payload = encodeSubscriptionPayload({
      messageType: 'DATA_MESSAGE',
      owner: account,
      logGroup: naming.bedrockLogGroupName(),
      logStream: 'aws/bedrock/modelinvocations',
      subscriptionFilters: [naming.enrichmentLambdaName()],
      logEvents: [{ id: randomUUID(), timestamp: Date.now(), message: JSON.stringify(record) }],
    });
    const invokeEnrichment = async (): Promise<void> => {
      const response = await lambda.send(
        new InvokeCommand({
          FunctionName: naming.enrichmentLambdaName(),
          InvocationType: 'RequestResponse',
          Payload: Buffer.from(JSON.stringify(payload), 'utf-8'),
        }),
      );
      expect(response.StatusCode).toBe(200);
      expect(response.FunctionError).toBeUndefined();
    };

    // Step 3 (expected value). Derive the Enriched_Invocation from the same raw record.
    const raw = RawInvocationRecordSchema.parse(record);
    const derived = deriveEnrichedInvocation(
      raw,
      {
        agentId: agent.agentId,
        configName,
        roleName: naming.roleName(configName),
        profile: { profileEntityId, label: binding.label, modelId: binding.modelId },
      },
      { stage },
    );
    if (derived.status !== 'enriched') {
      throw new Error(`The fixture was not derived (${derived.reason}).`);
    }
    const expected = derived.invocation;

    // Step 2. First invocation, then read back by Request_Lookup and by Window_Query.
    const firstStartedAtMs = Date.now();
    await invokeEnrichment();
    const lookup = await pollLookup(requestId);
    const firstLagMs = Date.now() - firstStartedAtMs;
    const window = await readWindow(occurredAt);
    const firstWindowCount = window.page.records.filter((r) => r.requestId === requestId).length;
    console.log(
      `[live] invocation 1: delivery lag ${String(firstLagMs)} ms (invoke to lookup hit), ` +
        `${String(firstWindowCount)} record(s) in the window ` +
        '(recorded, not asserted)',
    );

    const lookedUp = (lookup.body as Envelope<EnrichedInvocation>).data;
    const fromWindow = window.page.records.filter((r) => r.requestId === requestId);
    expect(fromWindow).toHaveLength(1);

    // Step 3. Field by field comparison, so a failure names the field.
    for (const returned of [lookedUp, ...fromWindow]) {
      expect(Object.keys(returned).sort()).toEqual(Object.keys(expected).sort());
      for (const field of Object.keys(expected) as (keyof EnrichedInvocation)[]) {
        expect(returned[field], `field ${field}`).toEqual(expected[field]);
      }
    }

    // Step 4. The stored item. The keys come from the keys-only index, which holds the table keys.
    const a = INVOCATION_STORE_ATTRIBUTES;
    const lookupKeys = await dynamo.send(
      new QueryCommand({
        TableName: tableName,
        IndexName: INVOCATION_STORE_INDEXES.requestLookup,
        KeyConditionExpression: '#g = :g',
        ExpressionAttributeNames: { '#g': a.gsi1pk },
        ExpressionAttributeValues: { ':g': { S: `REQ#${requestId}` } },
      }),
    );
    expect(lookupKeys.Items).toHaveLength(1);
    const keyItem = lookupKeys.Items?.[0];
    if (keyItem === undefined) throw new Error('The request lookup index holds no item.');
    const pk = stringAttribute(keyItem, a.pk);
    const sk = stringAttribute(keyItem, a.sk);

    const stored = await dynamo.send(
      new GetItemCommand({
        TableName: tableName,
        Key: { [a.pk]: { S: pk }, [a.sk]: { S: sk } },
        ConsistentRead: true,
      }),
    );
    const item = stored.Item;
    if (item === undefined) throw new Error('GetItem returned no item for the lookup keys.');
    const ttl = item[a.ttl];
    expect(ttl?.N, 'ttl is a Number').toBeDefined();
    const expectedTtl =
      Math.floor(new Date(expected.occurredAt).getTime() / 1000) +
      TELEMETRY_LIMITS.invocationStoreRetentionDays * SECONDS_PER_DAY;
    expect(Math.abs(Number(ttl?.N) - expectedTtl)).toBeLessThanOrEqual(1);
    expect(item['entityType']?.S).toBe('invocation');
    expect(item['ctx']?.S).toBe('telemetry');
    expect(item['schemaVersion']?.N).toBe('1');
    const ingestedAt = stringAttribute(item, 'ingestedAt');
    expect(new Date(ingestedAt).getTime()).toBeGreaterThanOrEqual(
      new Date(expected.occurredAt).getTime(),
    );

    // Step 5. The second invocation with the same payload leaves one item for the requestId.
    const secondStartedAtMs = Date.now();
    await invokeEnrichment();
    const secondLookup = await pollLookup(requestId);
    const secondLagMs = Date.now() - secondStartedAtMs;
    const secondWindow = await readWindow(occurredAt);
    const secondWindowRecords = secondWindow.page.records.filter((r) => r.requestId === requestId);
    console.log(
      `[live] invocation 2: delivery lag ${String(secondLagMs)} ms (invoke to lookup hit), ` +
        `${String(secondWindowRecords.length)} record(s) in the window ` +
        '(recorded, not asserted)',
    );
    expect(secondWindowRecords).toHaveLength(1);

    const partition = await dynamo.send(
      new QueryCommand({
        TableName: tableName,
        KeyConditionExpression: '#p = :p',
        ExpressionAttributeNames: { '#p': a.pk },
        ExpressionAttributeValues: { ':p': { S: pk } },
        ConsistentRead: true,
      }),
    );
    const partitionItems = (partition.Items ?? []).filter((i) =>
      stringAttribute(i, a.sk).endsWith(`#${requestId}`),
    );
    expect(partitionItems).toHaveLength(1);

    // Step 6. No content sentinel in the stored item or in any API body.
    const searched = [
      JSON.stringify(item),
      JSON.stringify(partitionItems),
      lookup.text,
      secondLookup.text,
      window.result.text,
      secondWindow.result.text,
    ];
    for (const sentinel of CONTENT_SENTINELS) {
      for (const text of searched) {
        expect(text).not.toContain(sentinel);
      }
    }
  });
});
