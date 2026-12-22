// Schemas
export * from './schemas/index.js';
// Types
export * from './types/index.js';
// Entity factories
export * from './entity/index.js';
// Errors
export * from './errors/index.js';
// Constants & naming
export * from './constants/index.js';
// Config (shape catalog)
export * from './config/index.js';
// Validators
export * from './validators/index.js';
// Shared algorithms (shape resolution, policy assembly)
export * from './shared/algorithms/index.js';
// Capability domain (Grant_Identity, row selection, deduplication)
export * from './domain/capability/index.js';
// Telemetry domain (PutEvents batch planning, Profile_Entity_Id extraction)
export * from './domain/telemetry/index.js';
// Fleet domain (breaker state rules)
export * from './domain/fleet/index.js';
// Identity domain (agent role compliance)
export * from './domain/identity/index.js';
// Utilities (ID generator)
export * from './utilities/index.js';
// Test generators (fast-check arbitraries). Test-only; "sideEffects": false
// in package.json keeps them out of handler bundles.
export * from './test-generators/index.js';
