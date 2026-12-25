import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { AgentContract } from './contract.js';
import { createServer } from './server.js';
import type { RunTurn } from './turn.js';

const contract: AgentContract = {
  configName: 'test-runtime',
  profiles: {
    default: 'arn:aws:bedrock:us-east-1:123456789012:application-inference-profile/abc',
    alt: 'arn:aws:bedrock:us-east-1:123456789012:application-inference-profile/def',
  },
  defaultProfile: 'default',
  guardrailIdentifier: 'arn:aws:bedrock:us-east-1:123456789012:guardrail/g1',
  guardrailVersion: 'DRAFT',
  maxOutputTokens: 64,
  systemPrompt: 'Be brief.',
};

let server: Server | undefined;

async function start(
  runTurn: RunTurn,
  log: (line: string) => void = () => undefined,
): Promise<string> {
  server = createServer({ contract, runTurn, log });
  await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

afterEach(async () => {
  const current = server;
  server = undefined;
  if (current) await new Promise((resolve) => current.close(resolve));
  vi.restoreAllMocks();
});

function post(base: string, body: string): Promise<Response> {
  return fetch(`${base}/invocations`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
  });
}

describe('Runtime_Agent request log', () => {
  const PROMPT = 'secret prompt text';
  const OUTPUT = 'secret model output';

  it('writes one invocation line per successful call, without the prompt or output', async () => {
    const lines: string[] = [];
    const runTurn = vi.fn<RunTurn>().mockResolvedValue({
      output: OUTPUT,
      stopReason: 'endTurn',
      usage: { inputTokens: 38, outputTokens: 5 },
    });
    const base = await start(runTurn, (line) => lines.push(line));
    expect((await post(base, JSON.stringify({ prompt: PROMPT }))).status).toBe(200);
    expect(lines.map((l) => JSON.parse(l) as unknown)).toEqual([
      {
        event: 'invocation',
        status: 200,
        profileLabel: 'default',
        stopReason: 'endTurn',
        inputTokens: 38,
        outputTokens: 5,
      },
    ]);
    expect(lines.join('\n')).not.toContain(PROMPT);
    expect(lines.join('\n')).not.toContain(OUTPUT);
  });

  it('writes one bad-request line per rejected body, without the body', async () => {
    const lines: string[] = [];
    const base = await start(vi.fn<RunTurn>(), (line) => lines.push(line));
    await post(base, 'not json');
    await post(base, JSON.stringify({ prompt: PROMPT, profileLabel: 'nope' }));
    expect(lines.map((l) => JSON.parse(l) as unknown)).toEqual([
      { event: 'bad-request', status: 400, error: 'bad-request' },
      { event: 'bad-request', status: 400, error: 'unknown-profile' },
    ]);
    expect(lines.join('\n')).not.toContain(PROMPT);
  });

  it('writes no line for /ping', async () => {
    const lines: string[] = [];
    const base = await start(vi.fn<RunTurn>(), (line) => lines.push(line));
    await fetch(`${base}/ping`);
    expect(lines).toEqual([]);
  });
});

describe('Runtime_Agent server', () => {
  it('answers /ping with 200 and status Healthy', async () => {
    const runTurn = vi.fn<RunTurn>();
    const base = await start(runTurn);
    const res = await fetch(`${base}/ping`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'Healthy' });
  });

  it('answers 404 for another path', async () => {
    const base = await start(vi.fn<RunTurn>());
    expect((await fetch(`${base}/nope`)).status).toBe(404);
  });

  it('answers 400 for a bad body without a turn', async () => {
    const runTurn = vi.fn<RunTurn>();
    const base = await start(runTurn);
    for (const body of ['not json', '[]', '{"prompt":""}', '{"prompt":5}']) {
      expect((await post(base, body)).status).toBe(400);
    }
    expect(runTurn).not.toHaveBeenCalled();
  });

  it('answers 400 with the label for an unknown label, without a turn', async () => {
    const runTurn = vi.fn<RunTurn>();
    const base = await start(runTurn);
    const res = await post(base, '{"prompt":"hi","profileLabel":"nope"}');
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'unknown-profile', label: 'nope' });
    expect(runTurn).not.toHaveBeenCalled();
  });

  it('answers 200 with output, label, model ID, stop reason and usage', async () => {
    const runTurn = vi.fn<RunTurn>().mockResolvedValue({
      output: 'hello',
      stopReason: 'endTurn',
      usage: { inputTokens: 3, outputTokens: 2 },
    });
    const base = await start(runTurn);
    const res = await post(base, '{"prompt":"hi","profileLabel":"alt","maxTokens":500}');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      output: 'hello',
      profileLabel: 'alt',
      modelId: contract.profiles['alt'],
      stopReason: 'endTurn',
      usage: { inputTokens: 3, outputTokens: 2 },
    });
    expect(runTurn).toHaveBeenCalledWith(
      expect.objectContaining({ maxTokens: 64, guardrailVersion: 'DRAFT' }),
      'hi',
      'Be brief.',
    );
  });

  it('answers 403 access-denied for a wrapped AccessDeniedException', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const cause = new Error('not authorized');
    cause.name = 'AccessDeniedException';
    const runTurn = vi.fn<RunTurn>().mockRejectedValue(new Error('model failed', { cause }));
    const base = await start(runTurn);
    const res = await post(base, '{"prompt":"hi"}');
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'access-denied' });
  });

  it('answers 424 model-error with the class name and no message for another error', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const cause = new Error('slow down please');
    cause.name = 'ThrottlingException';
    const runTurn = vi.fn<RunTurn>().mockRejectedValue(new Error('model failed', { cause }));
    const base = await start(runTurn);
    const res = await post(base, '{"prompt":"hi"}');
    expect(res.status).toBe(424);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: 'model-error', errorName: 'ThrottlingException' });
    expect(text).not.toContain('slow down');
    expect(text).not.toContain('model failed');
  });
});
