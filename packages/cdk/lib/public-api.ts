/**
 * Public entry point of @hecaton/cdk (D100). Named exports only.
 *
 * The package loads from TypeScript source through the `hecaton-source` export condition, so
 * the Platform_Assets (Lambda entries, edge sources, default Telemetry_Config) resolve by path
 * relative to this source tree. A runner must pass `--conditions=hecaton-source` (GAP-P3-61).
 */
export { composeStage } from './app/compose-stage.js';
export type { ComposeStageOptions, ComposedStage } from './app/compose-stage.js';
export { loadSeeds } from './app/load-seeds.js';
export type { Seed } from './app/load-seeds.js';

export { SharedInfraStack } from './stacks/shared-infra.stack.js';
export type { SharedInfraStackProps } from './stacks/shared-infra.stack.js';
export { WebStack } from './stacks/web.stack.js';
export type { WebStackProps } from './stacks/web.stack.js';
export { AgentConfigStack } from './stacks/agent-config.stack.js';
export type { AgentConfigStackProps } from './stacks/agent-config.stack.js';
export { AgentCoreManagedStack } from './stacks/agentcore-managed.stack.js';
export type { AgentCoreManagedStackProps } from './stacks/agentcore-managed.stack.js';
export { AgentCoreRuntimeStack } from './stacks/agentcore-runtime.stack.js';
export type { AgentCoreRuntimeStackProps } from './stacks/agentcore-runtime.stack.js';

export { ADMIN_EMAIL_CONTEXT_KEY, resolveAdminEmail } from './config/admin-email.js';
export type { RuntimeConfig } from './config/runtime-config.js';
export type { AgentContract } from './config/agent-contract.js';
export { AGENT_CONTRACT_VARIABLES, toAgentContractEnv } from './config/agent-contract.js';
export { SPEND_BUDGET_CONTEXT_KEY } from './config/spend-budget.js';
export {
  SUBSCRIBER_CONFIG_CONTEXT_KEY,
  parseSubscriberConfig,
} from './config/subscriber-config.js';
export {
  TELEMETRY_CONFIG_CONTEXT_KEY,
  assertAlarmProjections,
  assertDetectionConfig,
  loadTelemetryConfig,
} from './config/telemetry-config.js';
export {
  readDetectionContext,
  resolveDetectionThresholds,
  validateDetectionThresholds,
} from './config/detection-thresholds.js';
export type { DetectionThresholdsOverride } from './config/detection-thresholds.js';
export {
  WEB_FLAG_CONTEXT_KEY,
  assertSiteBuild,
  assertWebStage,
  resolveWebFlag,
} from './config/web.js';
