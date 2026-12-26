import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  assertSiteBuild,
  assertWebStage,
  contentSecurityPolicy,
  resolveWebFlag,
} from '../../lib/config/web.js';

describe('resolveWebFlag', () => {
  it.each([
    [true, true],
    ['true', true],
    ['false', false],
    [false, false],
    [undefined, false],
    [1, false],
  ])('%j gives %j', (raw, expected) => {
    expect(resolveWebFlag(raw)).toBe(expected);
  });
});

describe('assertWebStage', () => {
  it.each(['dev', 'itest-a'])('accepts %s', (stage) => {
    expect(() => assertWebStage(stage)).not.toThrow();
  });

  it('refuses prod with a message naming prod and deployWeb', () => {
    expect(() => assertWebStage('prod')).toThrow(/prod/);
    expect(() => assertWebStage('prod')).toThrow(/deployWeb/);
  });
});

describe('assertSiteBuild', () => {
  const dirs: string[] = [];
  const tempDir = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'hecaton-site-'));
    dirs.push(dir);
    return dir;
  };
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it('returns the directory when index.html exists', () => {
    const dir = tempDir();
    writeFileSync(join(dir, 'index.html'), '<html></html>');
    expect(assertSiteBuild(dir)).toBe(dir);
  });

  it('throws naming the build command when index.html is missing', () => {
    expect(() => assertSiteBuild(tempDir())).toThrow('pnpm --filter @hecaton/web build');
  });
});

describe('contentSecurityPolicy', () => {
  const domain = 'https://hecaton-dev-ops.auth.us-east-1.amazoncognito.com';
  const csp = contentSecurityPolicy({ region: 'us-east-1', authDomainUrl: domain });
  const directives = new Map(
    csp.split('; ').map((d) => {
      const [name, ...sources] = d.split(' ');
      return [name, sources] as const;
    }),
  );

  it('has exactly the expected directives, in order', () => {
    expect([...directives.keys()]).toEqual([
      'default-src',
      'script-src',
      'style-src',
      'img-src',
      'font-src',
      'connect-src',
      'object-src',
      'base-uri',
      'frame-ancestors',
      'form-action',
    ]);
    expect(directives.get('default-src')).toEqual(["'self'"]);
    expect(directives.get('script-src')).toEqual(["'self'"]);
    expect(directives.get('style-src')).toEqual(["'self'"]);
    expect(directives.get('object-src')).toEqual(["'none'"]);
    expect(directives.get('base-uri')).toEqual(["'self'"]);
    expect(directives.get('frame-ancestors')).toEqual(["'none'"]);
    expect(directives.get('form-action')).toEqual(["'self'"]);
  });

  it('allows exactly three connect-src sources', () => {
    expect(directives.get('connect-src')).toEqual([
      "'self'",
      'https://cognito-idp.us-east-1.amazonaws.com',
      domain,
    ]);
  });

  it('allows data: only in img-src and font-src', () => {
    for (const [name, sources] of directives) {
      expect(sources.includes('data:')).toBe(name === 'img-src' || name === 'font-src');
    }
  });

  it("has no 'unsafe-eval' or 'unsafe-inline'", () => {
    expect(csp).not.toContain('unsafe-eval');
    expect(csp).not.toContain('unsafe-inline');
  });
});
