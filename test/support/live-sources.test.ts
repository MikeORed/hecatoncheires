import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { isSensitiveLine } from '../live/global-setup.js';

const LIVE_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'live');

function liveSources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return liveSources(path);
    return entry.name.endsWith('.ts') ? [path] : [];
  });
}

describe('live tier sources', () => {
  it('no live file sends an API key or reads the removed output', () => {
    const banned = ['x-api-key', 'ApiKeyValue'];
    for (const path of liveSources(LIVE_DIR)) {
      const text = readFileSync(path, 'utf-8');
      for (const word of banned) expect(text.includes(word), `${path} has ${word}`).toBe(false);
    }
  });
});

describe('isSensitiveLine', () => {
  it.each([
    'MachineClientSecretName = x',
    '{"client_secret":"x"}',
    '"access_token": "abc"',
    'authorization: Bearer abc',
    'CLIENTSECRET',
    'bearer abc',
  ])('drops %j', (line) => {
    expect(isSensitiveLine(line)).toBe(true);
  });

  it.each(['Hecaton-Itest-SharedInfra: deploying...', 'ApiGatewayUrl = https://x/prod/', ''])(
    'keeps %j',
    (line) => {
      expect(isSensitiveLine(line)).toBe(false);
    },
  );
});
