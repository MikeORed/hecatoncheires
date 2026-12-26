import { ValidationError } from '../errors/index.js';
import type { AgentType } from '../types/index.js';
import { AWS_IAM_ROLE_NAME_MAX_LENGTH } from './limits.js';

/** Options for agent-scoped tag helpers. */
export interface AgentTagOptions {
  agentType: AgentType;
}

/** Accepted AgentCore Runtime names: a letter, then up to 47 letters, digits or underscores. */
export const RUNTIME_NAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9_]{0,47}$/;

/** True when `name` is an acceptable AgentCore Runtime name. */
export function isValidRuntimeName(name: string): boolean {
  return RUNTIME_NAME_PATTERN.test(name);
}

/**
 * Deterministic resource name generator for all Hecatoncheires AWS resources.
 * Produces consistent, environment-aware names from a stage and configName.
 */
export class NamingGenerator {
  private readonly stage: string;

  /** The short project prefix used in all resource names. */
  readonly projectPrefix = 'hecaton' as const;

  /** The full project name used in tag keys and metadata. */
  readonly projectFullName = 'hecatoncheires' as const;

  constructor(stage: string) {
    if (!stage || stage.trim().length === 0) {
      throw new ValidationError('Stage must be a non-empty string');
    }
    this.stage = stage;
  }

  /**
   * The fixed inline policy name for the modulated operating policy.
   * Pattern: {projectPrefix}-operating-policy
   */
  operatingPolicyName(): string {
    return `${this.projectPrefix}-operating-policy`;
  }

  /**
   * Pattern: hecaton-{stage}-{configName}-agent-role. Throws a ValidationError when the name
   * exceeds the IAM role name limit, so an over-long config name fails at synth.
   */
  roleName(configName: string): string {
    const name = `${this.projectPrefix}-${this.stage}-${configName}-agent-role`;
    if (name.length > AWS_IAM_ROLE_NAME_MAX_LENGTH) {
      throw new ValidationError(
        `Role name for stage "${this.stage}" and config "${configName}" is ${name.length} ` +
          `characters; the IAM limit is ${AWS_IAM_ROLE_NAME_MAX_LENGTH}`,
      );
    }
    return name;
  }

  /** Permission boundary managed policy. Pattern: hecaton-{stage}-{configName}-agent-boundary */
  agentBoundaryPolicyName(configName: string): string {
    return `${this.projectPrefix}-${this.stage}-${configName}-agent-boundary`;
  }

  /**
   * Inverse of `roleName` for this stage: returns the configName embedded in an agent role
   * name, or undefined when the name is not `hecaton-{stage}-{configName}-agent-role`
   * (shared-stack roles, roles of another stage, an empty configName).
   */
  parseAgentRoleName(roleName: string): { configName: string } | undefined {
    const prefix = `${this.projectPrefix}-${this.stage}-`;
    const suffix = '-agent-role';
    if (!roleName.startsWith(prefix) || !roleName.endsWith(suffix)) return undefined;
    if (roleName.length <= prefix.length + suffix.length) return undefined;
    return { configName: roleName.slice(prefix.length, roleName.length - suffix.length) };
  }

  /** Pattern: hecaton-{stage}-{configName}-profile */
  profileName(configName: string): string {
    return `${this.projectPrefix}-${this.stage}-${configName}-profile`;
  }

  /** Pattern: hecaton-{stage}-{configName}-{label}-profile */
  multiProfileName(configName: string, label: string): string {
    return `${this.projectPrefix}-${this.stage}-${configName}-${label}-profile`;
  }

  /** Per-profile alarm naming. Pattern: hecaton-{stage}-{configName}-{label}-{type}-alarm */
  perProfileAlarmNames(
    configName: string,
    label: string,
  ): { token: string; block: string; observation: string } {
    const prefix = `${this.projectPrefix}-${this.stage}-${configName}-${label}`;
    return {
      token: `${prefix}-token-alarm`,
      block: `${prefix}-block-alarm`,
      observation: `${prefix}-observation-alarm`,
    };
  }

  /** Per-agent composite alarm wired to the breaker. Pattern: hecaton-{stage}-{configName}-composite */
  compositeAlarmName(configName: string): string {
    return `${this.projectPrefix}-${this.stage}-${configName}-composite`;
  }

  /**
   * Inverse of `compositeAlarmName`: returns the configName embedded in a composite alarm
   * name, or undefined when the name does not match. Stage-agnostic (the stage segment is
   * any run of non-hyphen characters), so it does not depend on this instance's stage.
   */
  parseCompositeAlarmName(alarmName: string): string | undefined {
    const m = new RegExp(`^${this.projectPrefix}-[^-]+-(.+)-composite$`).exec(alarmName);
    return m ? m[1] : undefined;
  }

  /** Per-config Speed_Alarm. Pattern: hecaton-{stage}-{configName}-speed-alarm */
  speedAlarmName(configName: string): string {
    return `${this.projectPrefix}-${this.stage}-${configName}-speed-alarm`;
  }

  /** Per-config Tool_Alarm. Pattern: hecaton-{stage}-{configName}-tool-alarm */
  toolAlarmName(configName: string): string {
    return `${this.projectPrefix}-${this.stage}-${configName}-tool-alarm`;
  }

  /** Pattern: hecaton-{stage}-{configName}-guardrail */
  guardrailName(configName: string): string {
    return `${this.projectPrefix}-${this.stage}-${configName}-guardrail`;
  }

  /** Patterns: token-alarm, block-alarm, observation-alarm */
  alarmNames(configName: string): { token: string; block: string; observation: string } {
    const prefix = `${this.projectPrefix}-${this.stage}-${configName}`;
    return {
      token: `${prefix}-token-alarm`,
      block: `${prefix}-block-alarm`,
      observation: `${prefix}-observation-alarm`,
    };
  }

  /** Patterns: signals.fifo, signals-dlq.fifo */
  queueNames(configName: string): { signals: string; dlq: string } {
    const prefix = `${this.projectPrefix}-${this.stage}-${configName}`;
    return {
      signals: `${prefix}-signals.fifo`,
      dlq: `${prefix}-signals-dlq.fifo`,
    };
  }

  /** Pattern: hecaton-{stage}-{handlerName} */
  lambdaName(handlerName: string): string {
    return `${this.projectPrefix}-${this.stage}-${handlerName}`;
  }

  /** Pattern: hecaton-{stage}-{configName}-{purpose} */
  ruleName(configName: string, purpose: string): string {
    return `${this.projectPrefix}-${this.stage}-${configName}-${purpose}`;
  }

  /**
   * Pattern: hecaton_{stage}_{configName}_harness (underscore-delimited).
   *
   * The AWS::BedrockAgentCore::Harness HarnessName property must match
   * ^[a-zA-Z][a-zA-Z0-9_]{0,39}$ — it allows only letters, digits, and
   * underscores (no hyphens), must start with a letter, and is capped at
   * 40 characters. Hyphens from configName are normalized to underscores.
   */
  harnessName(configName: string): string {
    return `${this.projectPrefix}_${this.stage}_${configName}_harness`.replace(/-/g, '_');
  }

  /**
   * Pattern: hecaton_{stage}_{configName}_runtime (underscore-delimited).
   * AWS::BedrockAgentCore::Runtime names must match RUNTIME_NAME_PATTERN; hyphens are
   * normalized to underscores. Callers check the result with `isValidRuntimeName`.
   */
  runtimeName(configName: string): string {
    return `${this.projectPrefix}_${this.stage}_${configName}_runtime`.replace(/-/g, '_');
  }

  /** Account-wide daily AI cost budget of the stage. Pattern: hecaton-{stage}-spend-budget */
  spendBudgetName(): string {
    return `${this.projectPrefix}-${this.stage}-spend-budget`;
  }

  /** SNS topic that carries the spend budget notification. Pattern: hecaton-{stage}-spend-budget-alerts */
  budgetTopicName(): string {
    return `${this.projectPrefix}-${this.stage}-spend-budget-alerts`;
  }

  /** Pattern: Hecaton-{Stage}-{Purpose} (first letter of stage capitalized) */
  stackName(purpose: string): string {
    const capitalizedPrefix =
      this.projectPrefix.charAt(0).toUpperCase() + this.projectPrefix.slice(1);
    const capitalizedStage = this.stage.charAt(0).toUpperCase() + this.stage.slice(1);
    return `${capitalizedPrefix}-${capitalizedStage}-${purpose}`;
  }

  /** Pattern: hecaton-{stage}-grant-ledger */
  tableName(): string {
    return `${this.projectPrefix}-${this.stage}-grant-ledger`;
  }

  /** Pattern: hecaton-{stage}-ops-bus */
  busName(): string {
    return `${this.projectPrefix}-${this.stage}-ops-bus`;
  }

  /** Pattern: hecaton-{stage}-notifications */
  snsTopicName(): string {
    return `${this.projectPrefix}-${this.stage}-notifications`;
  }

  /** Pattern: hecaton-{stage}-api */
  apiGatewayName(): string {
    return `${this.projectPrefix}-${this.stage}-api`;
  }

  /** Pattern: hecaton-{stage}-agent-registry */
  agentRegistryTableName(): string {
    return `${this.projectPrefix}-${this.stage}-agent-registry`;
  }

  /** Pattern: hecaton-{stage}-invocation-store */
  invocationStoreTableName(): string {
    return `${this.projectPrefix}-${this.stage}-invocation-store`;
  }

  /** Pattern: hecaton-{stage}-platform */
  appConfigApplicationName(): string {
    return `${this.projectPrefix}-${this.stage}-platform`;
  }

  /** Pattern: hecaton-{stage}-{environmentName} (defaults to stage) */
  appConfigEnvironmentName(environmentName?: string): string {
    return `${this.projectPrefix}-${this.stage}-${environmentName ?? this.stage}`;
  }

  /** Pattern: hecaton-{stage}-{configName}-tunables */
  appConfigProfileName(configName: string): string {
    return `${this.projectPrefix}-${this.stage}-${configName}-tunables`;
  }

  /** Pattern: hecaton-{stage}-drift-detection */
  driftDetectionLambdaName(): string {
    return `${this.projectPrefix}-${this.stage}-drift-detection`;
  }

  /** Pattern: hecaton-{stage}-evaluate-role-drift */
  roleDriftLambdaName(): string {
    return `${this.projectPrefix}-${this.stage}-evaluate-role-drift`;
  }

  /** Pattern: hecaton-{stage}-agent-role-drift */
  roleDriftRuleName(): string {
    return `${this.projectPrefix}-${this.stage}-agent-role-drift`;
  }

  /** AWS Config configuration recorder. Pattern: hecaton-{stage}-config-recorder */
  configRecorderName(): string {
    return `${this.projectPrefix}-${this.stage}-config-recorder`;
  }

  /** AWS Config delivery channel. Pattern: hecaton-{stage}-config-delivery */
  configDeliveryChannelName(): string {
    return `${this.projectPrefix}-${this.stage}-config-delivery`;
  }

  /** Pattern: /aws/bedrock/invocations/{stage} */
  bedrockLogGroupName(): string {
    return `/aws/bedrock/invocations/${this.stage}`;
  }

  /**
   * Overflow S3 destination for Bedrock large-payload log delivery.
   * S3 bucket names are globally unique, so account and region are folded in.
   * Pattern: hecaton-{stage}-bedrock-logs-overflow-{account}-{region}
   */
  bedrockOverflowBucketName(account: string, region: string): string {
    if (!account || account.trim().length === 0) {
      throw new ValidationError('Account must be a non-empty string');
    }
    if (!region || region.trim().length === 0) {
      throw new ValidationError('Region must be a non-empty string');
    }
    return `${this.projectPrefix}-${this.stage}-bedrock-logs-overflow-${account}-${region}`;
  }

  /** Pattern: hecaton-{stage}-enrich-invocation-log (handler `enrich-invocation-log.logs.ts`) */
  enrichmentLambdaName(): string {
    return this.lambdaName('enrich-invocation-log');
  }

  /**
   * Subscription filter on the Bedrock invocation log group, named after the Lambda it feeds.
   * Pattern: hecaton-{stage}-enrich-invocation-log
   */
  enrichmentSubscriptionFilterName(): string {
    return this.enrichmentLambdaName();
  }

  /** Enrichment Lambda Failure_Destination queue. Pattern: hecaton-{stage}-enrich-failures */
  enrichmentFailureQueueName(): string {
    return `${this.projectPrefix}-${this.stage}-enrich-failures`;
  }

  /** Dead-letter queue of the ops-bus rule targets. Pattern: hecaton-{stage}-routing-dlq */
  routingDlqName(): string {
    return `${this.projectPrefix}-${this.stage}-routing-dlq`;
  }

  /**
   * Ops-bus notification rules, one per routed detail type.
   * Patterns: hecaton-{stage}-notify-breaker, hecaton-{stage}-notify-drift,
   * hecaton-{stage}-notify-drift-state, hecaton-{stage}-notify-rearm,
   * hecaton-{stage}-notify-sensitive-tool
   */
  notificationRuleNames(): {
    breaker: string;
    drift: string;
    driftState: string;
    rearm: string;
    sensitiveTool: string;
  } {
    const prefix = `${this.projectPrefix}-${this.stage}`;
    return {
      breaker: `${prefix}-notify-breaker`,
      drift: `${prefix}-notify-drift`,
      driftState: `${prefix}-notify-drift-state`,
      rearm: `${prefix}-notify-rearm`,
      sensitiveTool: `${prefix}-notify-sensitive-tool`,
    };
  }

  /** Pattern: hecaton-{stage}-operators */
  userPoolName(): string {
    return `${this.projectPrefix}-${this.stage}-operators`;
  }

  /** Cognito domain prefix. Pattern: hecaton-{stage}-ops */
  authDomainPrefix(): string {
    return `${this.projectPrefix}-${this.stage}-ops`;
  }

  /** Secrets Manager name of the Machine_Client secret. Pattern: hecaton/{stage}/machine-client */
  machineClientSecretName(): string {
    return `${this.projectPrefix}/${this.stage}/machine-client`;
  }

  /** Pattern: hecaton-{stage}-spa */
  spaClientName(): string {
    return `${this.projectPrefix}-${this.stage}-spa`;
  }

  /** Pattern: hecaton-{stage}-machine */
  machineClientName(): string {
    return `${this.projectPrefix}-${this.stage}-machine`;
  }

  /** Hosted_Client of the Web stack. Pattern: hecaton-{stage}-web-client */
  webClientName(): string {
    return `${this.projectPrefix}-${this.stage}-web-client`;
  }

  /** CloudFront Function that rewrites /api/*. Pattern: hecaton-{stage}-api-rewrite */
  apiRewriteFunctionName(): string {
    return `${this.projectPrefix}-${this.stage}-api-rewrite`;
  }

  /** CloudFront Function for SPA paths. Pattern: hecaton-{stage}-spa-fallback */
  spaFallbackFunctionName(): string {
    return `${this.projectPrefix}-${this.stage}-spa-fallback`;
  }

  /** CloudFront response headers policy. Pattern: hecaton-{stage}-web-headers */
  webHeadersPolicyName(): string {
    return `${this.projectPrefix}-${this.stage}-web-headers`;
  }

  /** Pattern: hecaton-{stage}-fleet */
  fleetDashboardName(): string {
    return `${this.projectPrefix}-${this.stage}-fleet`;
  }

  /** Pattern: hecaton-{stage}-{configName}-dashboard */
  configDashboardName(configName: string): string {
    return `${this.projectPrefix}-${this.stage}-${configName}-dashboard`;
  }

  /** Full tag set for per-agent resources. */
  agentTags(configName: string, opts: AgentTagOptions): Record<string, string> {
    return {
      ...this.sharedTags(),
      [`${this.projectFullName}:config`]: configName,
      [`${this.projectFullName}:agent-type`]: opts.agentType,
    };
  }

  /** Reduced tag set for shared infrastructure resources. */
  sharedTags(): Record<string, string> {
    return {
      [`${this.projectFullName}:managed`]: 'true',
      [`${this.projectFullName}:stage`]: this.stage,
    };
  }

  /** Agent tag set as CloudFormation { key, value }[] for L1 `tags` props. */
  agentTagsToCfn(configName: string, opts: AgentTagOptions): { key: string; value: string }[] {
    return this.toCfn(this.agentTags(configName, opts));
  }

  /** Shared tag set as CloudFormation { key, value }[] for L1 `tags` props. */
  sharedTagsToCfn(): { key: string; value: string }[] {
    return this.toCfn(this.sharedTags());
  }

  /** Shared record → { key, value }[] mapper (private, avoids duplication). */
  private toCfn(record: Record<string, string>): { key: string; value: string }[] {
    return Object.entries(record).map(([key, value]) => ({ key, value }));
  }
}
