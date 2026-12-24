/**
 * Dev-stage smoke check — read-only post-deploy verification.
 *
 * Verifies, against a deployed stage:
 *   1. Every `hecaton-{stage}-*` Lambda function reports the adopted runtime
 *      (`nodejs26.x`) via lambda:GetFunctionConfiguration.
 *   2. GET {ApiGatewayUrl}fleet (the query-fleet-state endpoint), called with a
 *      `hecaton/read` access token from the Machine_Client (client credentials
 *      grant), returns HTTP 200 and a well-formed envelope:
 *      `{ success: true, data: FleetAgent[] }`.
 *
 * Read-only: it only calls List/Get APIs, one token request and one GET on the
 * fleet endpoint. It writes nothing and does not deploy. The URLs and names come
 * from the outputs of the `Hecaton-{Stage}-SharedInfra` stack: `ApiGatewayUrl`,
 * `AuthDomainUrl`, `MachineClientId` and `MachineClientSecretName`. The client
 * secret is read with secretsmanager:GetSecretValue. The secret and the token are
 * never printed.
 *
 * Uses the AWS CLI (v2) rather than SDK clients, so it adds no dependency to
 * @hecaton/api. Needs read access to CloudFormation, Lambda and Secrets Manager.
 * Requires Node 18+ for global fetch.
 *
 * Usage (PowerShell), from repo root:
 *   node packages/api/scripts/smoke-check.mjs `
 *     --stage dev `
 *     --profile temp-creds-1 `
 *     [--region us-east-1] `
 *     [--runtime nodejs26.x]
 *
 * Exit code 0 when every check passes, 1 otherwise.
 */
import { execFileSync } from 'node:child_process';

const ADOPTED_RUNTIME = 'nodejs26.x';

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i]?.replace(/^--/, '');
    if (key) args[key] = argv[i + 1];
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
const stage = args.stage;
const profile = args.profile ?? process.env.AWS_PROFILE;
const region = args.region ?? process.env.AWS_REGION;
const expectedRuntime = args.runtime ?? ADOPTED_RUNTIME;

const missing = [];
if (!stage) missing.push('--stage');
if (!profile) missing.push('--profile (or AWS_PROFILE)');
if (missing.length > 0) {
  console.error(`Missing required arguments: ${missing.join(', ')}`);
  console.error('See the header of this script for usage.');
  process.exit(1);
}
if (!/^[a-z0-9-]+$/.test(stage)) {
  console.error(`Invalid --stage "${stage}": expected lowercase letters, digits, hyphens.`);
  process.exit(1);
}

const stackName = `Hecaton-${stage.charAt(0).toUpperCase()}${stage.slice(1)}-SharedInfra`;
const functionPrefix = `hecaton-${stage}-`;

/** Run an AWS CLI command (no shell) and return parsed JSON output. */
function aws(cliArgs) {
  const full = [...cliArgs, '--profile', profile, '--output', 'json'];
  if (region) full.push('--region', region);
  const out = execFileSync('aws', full, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: false,
  });
  return out.trim() ? JSON.parse(out) : null;
}

const results = [];
function record(name, ok, detail) {
  results.push({ name, ok });
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${name}${detail ? ` — ${detail}` : ''}`);
}

function checkRuntimes() {
  console.log(`\nLambda runtimes (expect ${expectedRuntime}, prefix "${functionPrefix}")`);
  const listed = aws([
    'lambda',
    'list-functions',
    '--query',
    `Functions[?starts_with(FunctionName, \`${functionPrefix}\`)].FunctionName`,
  ]);
  const names = Array.isArray(listed) ? listed : [];
  if (names.length === 0) {
    record('functions found', false, `no functions named ${functionPrefix}*`);
    return;
  }
  for (const name of names) {
    const config = aws(['lambda', 'get-function-configuration', '--function-name', name]);
    record(name, config?.Runtime === expectedRuntime, `runtime=${config?.Runtime}`);
  }
}

function getStackOutputs() {
  const described = aws(['cloudformation', 'describe-stacks', '--stack-name', stackName]);
  const outputs = {};
  for (const o of described?.Stacks?.[0]?.Outputs ?? []) {
    outputs[o.OutputKey] = o.OutputValue;
  }
  return outputs;
}

function isWellFormedFleetAgent(a) {
  return (
    a !== null &&
    typeof a === 'object' &&
    typeof a.agentId === 'string' &&
    typeof a.configName === 'string' &&
    typeof a.agentType === 'string' &&
    Array.isArray(a.modelIds) &&
    typeof a.status === 'string' &&
    typeof a.breakerState === 'string' &&
    Array.isArray(a.grants)
  );
}

/** Client credentials grant for `hecaton/read`. Prints the status only, never the secret or token. */
async function requestReadToken(authDomain, clientId, clientSecret) {
  const basic = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
  const response = await fetch(`${authDomain.replace(/\/+$/, '')}/oauth2/token`, {
    method: 'POST',
    headers: {
      authorization: `Basic ${basic}`,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ grant_type: 'client_credentials', scope: 'hecaton/read' }),
  });
  const body = await response.json().catch(() => ({}));
  const ok = response.ok && typeof body.access_token === 'string';
  record('token request', ok, `HTTP ${response.status}${ok ? '' : `, error ${body.error ?? 'unknown'}`}`);
  return ok ? body.access_token : undefined;
}

async function checkFleetEndpoint() {
  console.log(`\nquery-fleet-state endpoint (stack ${stackName})`);
  const outputs = getStackOutputs();
  const baseUrl = outputs.ApiGatewayUrl;
  const clientId = outputs.MachineClientId;
  const secretName = outputs.MachineClientSecretName;
  const authDomain = outputs.AuthDomainUrl;
  if (!baseUrl || !clientId || !secretName || !authDomain) {
    record(
      'stack outputs',
      false,
      'ApiGatewayUrl, MachineClientId, MachineClientSecretName or AuthDomainUrl output missing',
    );
    return;
  }
  const secret = aws(['secretsmanager', 'get-secret-value', '--secret-id', secretName]);
  if (!secret?.SecretString) {
    record('client secret', false, 'could not read the machine client secret');
    return;
  }
  const token = await requestReadToken(authDomain, clientId, secret.SecretString);
  if (!token) return;

  const url = new URL('fleet', baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`).toString();
  const response = await fetch(url, { method: 'GET', headers: { authorization: `Bearer ${token}` } });
  record('HTTP 200', response.status === 200, `GET ${url} -> ${response.status}`);

  let body;
  try {
    body = await response.json();
  } catch {
    record('response is JSON', false);
    return;
  }
  record('envelope success=true', body?.success === true);
  const data = body?.data;
  record('data is an array', Array.isArray(data), Array.isArray(data) ? `${data.length} agent(s)` : '');
  if (Array.isArray(data)) {
    record('every agent well-formed', data.every(isWellFormedFleetAgent));
  }
}

async function main() {
  console.log(`Smoke check: stage=${stage} profile=${profile}${region ? ` region=${region}` : ''}`);
  checkRuntimes();
  await checkFleetEndpoint();

  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${failed === 0 ? 'Smoke check passed.' : `Smoke check FAILED (${failed} failing).`}`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('\nSmoke check errored:');
  console.error(err instanceof Error ? `${err.name}: ${err.message}` : String(err));
  if (err && typeof err === 'object' && 'stderr' in err && err.stderr) {
    console.error(String(err.stderr).trim());
  }
  process.exit(1);
});
