// TODO: Reintroduce CDK property tests after a bundling optimization pass.
// These tests synth full stacks with NodejsFunction (esbuild) per iteration,
// making them prohibitively slow (~minutes) for fast-check's default numRuns.
//
// Before re-enabling, consider:
// - Using lambda.Code.fromInline() stubs in property test helpers
// - Splitting test groups into "fast" (unit) vs "slow" (integration/synth)
// - Reducing numRuns to 3-5 for CDK synth tests
// - Caching esbuild output across iterations
//
// Properties to cover again:
// - Resource naming consistency (NamingGenerator patterns)
// - Tag propagation completeness (mandatory tags on all resources)
// - External principal validation (openclaw requires externalPrincipalArn)
// - AgentConfigStack identity availability (outputs populated post-construction)
// - Resource co-location (profile, guardrail, boundary, role in same stack)

import { describe, it } from 'vitest';

describe('CDK property tests (disabled, pending bundling optimization)', () => {
  it.todo('resource naming consistency');
  it.todo('tag propagation completeness');
  it.todo('external principal validation for openclaw');
  it.todo('AgentConfigStack identity availability');
  it.todo('resource co-location');
});
