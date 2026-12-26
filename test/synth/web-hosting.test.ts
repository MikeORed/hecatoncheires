import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, inject, it } from 'vitest';
import { RuntimeConfigSchema } from '@hecaton/web';
import { loadAssembly, SYNTH_SCENARIOS } from '../support/synth.js';

/** The `config.json` source of the Web stack's SiteRoot deployment, read from the assembly. */
function readSiteConfig(outdir: string): Record<string, unknown> {
  const found = readdirSync(outdir)
    .filter((name) => name.startsWith('asset.') && statSync(join(outdir, name)).isDirectory())
    .map((name) => join(outdir, name, 'config.json'))
    .filter((path) => {
      try {
        return statSync(path).isFile();
      } catch {
        return false;
      }
    });
  expect(found).toHaveLength(1);
  return JSON.parse(readFileSync(found[0], 'utf-8')) as Record<string, unknown>;
}

interface TemplateJson {
  Resources?: Record<string, { Type: string; Properties?: unknown }>;
}

/** Rewrites the web scenario's stage-derived names to the default scenario's. */
function normalizeStage(template: unknown): string {
  return JSON.stringify(template).replaceAll('Synthweb', 'Synth').replaceAll('synthweb', 'synth');
}

describe('Web stack synthesis', () => {
  const outdirs = inject('synthOutdirs');
  const webStage = SYNTH_SCENARIOS.web.stage;
  const defaultStage = SYNTH_SCENARIOS.default.stage;

  it('creates the Web stack in the web scenario and not in the default one', async () => {
    const web = await loadAssembly(webStage, outdirs.web);
    const plain = await loadAssembly(defaultStage, outdirs.default);
    expect(Object.keys(web.templates)).toContain('Hecaton-Synthweb-Web');
    expect(Object.keys(plain.templates).filter((name) => name.endsWith('-Web'))).toEqual([]);
  });

  it('makes the Web stack depend on SharedInfra', () => {
    const manifest = JSON.parse(readFileSync(join(outdirs.web, 'manifest.json'), 'utf-8')) as {
      artifacts: Record<string, { dependencies?: string[] }>;
    };
    expect(manifest.artifacts['Hecaton-Synthweb-Web'].dependencies).toContain(
      'Hecaton-Synthweb-SharedInfra',
    );
  });

  it('leaves the SharedInfra resources equal in type and count', async () => {
    const web = await loadAssembly(webStage, outdirs.web);
    const plain = await loadAssembly(defaultStage, outdirs.default);
    // Logical IDs and Refs embed stage-derived hashes, so resources are compared by type and count.
    const byType = (template: unknown): Record<string, string[]> => {
      const resources = (JSON.parse(normalizeStage(template)) as TemplateJson).Resources ?? {};
      const grouped: Record<string, string[]> = {};
      for (const resource of Object.values(resources)) {
        (grouped[resource.Type] ??= []).push('resource');
      }
      for (const list of Object.values(grouped)) list.sort();
      return grouped;
    };
    const left = byType(web.templates['Hecaton-Synthweb-SharedInfra']);
    const right = byType(plain.templates['Hecaton-Synth-SharedInfra']);
    const differing = [...new Set([...Object.keys(left), ...Object.keys(right)])].filter(
      (type) => JSON.stringify(left[type]) !== JSON.stringify(right[type]),
    );
    expect(differing).toEqual([]);
  });
  it('writes a config.json with the keys of RuntimeConfigSchema and no secret or account ID', () => {
    const config = readSiteConfig(outdirs.web);
    expect(Object.keys(config).sort()).toEqual(
      Object.keys(RuntimeConfigSchema.innerType().shape).sort(),
    );
    for (const value of Object.values(config)) {
      expect(String(value)).not.toMatch(/\d{12}/);
      expect(String(value)).not.toMatch(/secret|password|token/i);
    }
  });
});
