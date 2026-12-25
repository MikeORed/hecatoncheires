/**
 * Fixed spend and volume limits for one live-tier run.
 *
 * Model spend comes from the governed harness invoke, kept to a handful of tiny invocations.
 * The detection scenario adds synthetic log records sent straight to the pipeline (no model
 * call) and waits for CloudWatch alarms to change state.
 *
 * The 3 US dollars per day figure (Live_Budget_Ceiling) is an upper bound this design stays
 * under. It is still not an enforced limit. The speed breaker now exists: it trips on a high
 * invocation rate, but it has a Detection_Floor (the log delivery delay, the alarm period and
 * the alarm evaluation time), so a burst shorter than the floor is not caught. It is a
 * detective control and does not cap spend. These constants are what bound a live run.
 *
 * Close-out cap: up to 6 harness invocations per live file (not a global counter), 1
 * unassigned-profile attempt, plus the synthetic-record and alarm-wait caps below.
 */

/**
 * Close-out run cap: governed harness invocations per live file, raised from 2 to 6. This is a
 * per-file limit, not a global counter across files. The run notes record the totals used.
 */
export const MAX_HARNESS_INVOCATIONS = 6;

/** Maximum attempts to invoke with an unassigned inference profile in one live file. */
export const MAX_UNASSIGNED_PROFILE_ATTEMPTS = 1;

/** Maximum output tokens requested per harness invocation. */
export const MAX_OUTPUT_TOKENS_PER_INVOCATION = 64;

/**
 * Run_Invocation_Cap: billable invocations (harness, unassigned-profile and runtime) across ALL
 * live files in one run. The Spend_Ledger enforces it before each AWS call, so it bounds what
 * the live tier can spend. The per-file cap above is kept.
 */
export const MAX_RUN_INVOCATIONS = 16;

/** Live_Budget_Ceiling: the Spend_Bound must stay at or below this many US dollars. */
export const LIVE_BUDGET_CEILING_USD = 3;

/**
 * Estimated input tokens of one model call. The live run records the measured input tokens
 * against this value; if the measurement is higher, raise it and run `pnpm test:synth` again.
 */
export const INPUT_TOKEN_ESTIMATE = 4000;

/**
 * Model calls one invocation can make in the worst case: the managed Seed's `maxIterations`.
 * A Runtime invocation makes one call (the agent never answers 5xx, so AgentCore does not re-send).
 */
export const MODEL_CALLS_PER_INVOCATION = 10;

/** Characters per token used to turn the input estimate into Guardrail text units (conservative). */
export const CHARS_PER_TOKEN_ESTIMATE = 4;

/** Distinct Runtime sessions one run can open (the runtime live file uses one). */
export const MAX_RUNTIME_SESSIONS = 2;

/** Runtime Seed `maxSessionLifetimeSeconds`. Billing stops at session end at the latest. */
export const RUNTIME_SESSION_LIFETIME_SECONDS = 900;

/** The Runtime microVM size assumed for billing (conservative upper figures). */
export const RUNTIME_VCPU = 2;
export const RUNTIME_MEMORY_GB = 4;

/**
 * Anthropic list prices are global-endpoint prices. The `us.` system inference profiles are
 * geographic (regional) endpoints, which Anthropic documents as 10 percent above global for
 * Claude Sonnet 4.5, Haiku 4.5 and later (see `MODEL_PRICES` sources).
 */
export const REGIONAL_ENDPOINT_PREMIUM = 1.1;

export interface ModelPrice {
  /** US dollars per million input tokens, with the regional premium applied. */
  readonly inputPerMTok: number;
  /** US dollars per million output tokens, with the regional premium applied. */
  readonly outputPerMTok: number;
  readonly source: string;
  readonly dateRead: string;
  /**
   * `third-party-first-party-vendor`: read from the model vendor's page (Anthropic), not from an
   * AWS page. The AWS Bedrock pricing page serves its price tables with scripts, so the fetched
   * HTML held no per-model price.
   */
  readonly provenance: string;
}

const ANTHROPIC_PRICING_URL = 'https://platform.claude.com/docs/en/about-claude/pricing';
const DATE_READ = '2026-12-25';
const MODEL_PRICES_DATE_READ = '2026-12-26';

/**
 * Prices per million tokens for every model of the example Seeds, keyed by model ID.
 * Base list prices read on 2026-12-26 from the Anthropic pricing page: Sonnet 5.6 2 and 10 USD,
 * Haiku 5.5 0.10 and 0.50 USD (prompts up to 100,000 tokens; the live prompts are far below it);
 * times the regional premium of 1.1. Claude 4.7 and later models use a tokenizer that makes about
 * 30 percent more tokens for the same text, so `INPUT_TOKEN_ESTIMATE` is re-measured in task 12.
 */
export const MODEL_PRICES: Readonly<Record<string, ModelPrice>> = {
  'us.anthropic.claude-sonnet-5-6': {
    inputPerMTok: 2 * REGIONAL_ENDPOINT_PREMIUM,
    outputPerMTok: 10 * REGIONAL_ENDPOINT_PREMIUM,
    source: ANTHROPIC_PRICING_URL,
    dateRead: MODEL_PRICES_DATE_READ,
    provenance: 'third-party-first-party-vendor',
  },
  'us.anthropic.claude-haiku-5-5': {
    inputPerMTok: 0.1 * REGIONAL_ENDPOINT_PREMIUM,
    outputPerMTok: 0.5 * REGIONAL_ENDPOINT_PREMIUM,
    source: ANTHROPIC_PRICING_URL,
    dateRead: MODEL_PRICES_DATE_READ,
    provenance: 'third-party-first-party-vendor',
  },
};

/**
 * Bedrock Guardrails content filter price, US dollars per 1,000 text units (1 unit = up to 1,000
 * characters; input and output are charged). The example guardrail has content filters only and
 * no denied topics (`defaultGuardrailConfig`), so one filter price applies.
 *
 * CONSERVATIVE UNVERIFIED VALUE. The page https://aws.amazon.com/bedrock/pricing/ (read
 * 2026-12-25) names the Guardrails prices but its price table is not in the fetched HTML, so the
 * figure could not be read from an AWS page. 0.15 is the figure last published for content
 * filters. Replace it with the value from the page when it is read in a browser.
 */
export const GUARDRAIL_PRICE = {
  perThousandTextUnits: 0.15,
  source: 'https://aws.amazon.com/bedrock/pricing/',
  dateRead: DATE_READ,
  provenance: 'unverified-conservative',
} as const;

/**
 * AgentCore Runtime consumption rates, US dollars per vCPU-hour and per GB-hour.
 *
 * Read on 2026-12-25 from the worked examples on https://aws.amazon.com/bedrock/agentcore/pricing/
 * (the headline rate table is not in the fetched HTML). The examples use two rate sets:
 * 0.1276 per vCPU-hour with 0.0169 per GB-hour, and 0.0895 per vCPU-hour with 0.00945 per GB-hour.
 * The higher set is used, so the bound stays conservative. Billing is per second.
 */
export const RUNTIME_COMPUTE_PRICE = {
  perVcpuHour: 0.1276,
  perGbHour: 0.0169,
  source: 'https://aws.amazon.com/bedrock/agentcore/pricing/',
  dateRead: DATE_READ,
  provenance: 'aws-page-worked-examples-higher-rate-set',
} as const;

/** Every input of `spendBound`. Each one can only raise the bound when it rises. */
export interface SpendBoundInput {
  readonly maxRunInvocations: number;
  readonly modelCallsPerInvocation: number;
  readonly inputTokenEstimate: number;
  readonly maxOutputTokens: number;
  /** Highest input and output prices (USD per million tokens) over the Seed models. */
  readonly maxInputPricePerMTok: number;
  readonly maxOutputPricePerMTok: number;
  readonly charsPerToken: number;
  readonly guardrailPricePerThousandUnits: number;
  readonly runtimeSessions: number;
  readonly maxSessionLifetimeSeconds: number;
  readonly runtimeVcpu: number;
  readonly runtimeMemoryGb: number;
  readonly vcpuHourPrice: number;
  readonly gbHourPrice: number;
}

export const DEFAULT_SPEND_BOUND_INPUT: SpendBoundInput = {
  maxRunInvocations: MAX_RUN_INVOCATIONS,
  modelCallsPerInvocation: MODEL_CALLS_PER_INVOCATION,
  inputTokenEstimate: INPUT_TOKEN_ESTIMATE,
  maxOutputTokens: MAX_OUTPUT_TOKENS_PER_INVOCATION,
  maxInputPricePerMTok: Math.max(...Object.values(MODEL_PRICES).map((p) => p.inputPerMTok)),
  maxOutputPricePerMTok: Math.max(...Object.values(MODEL_PRICES).map((p) => p.outputPerMTok)),
  charsPerToken: CHARS_PER_TOKEN_ESTIMATE,
  guardrailPricePerThousandUnits: GUARDRAIL_PRICE.perThousandTextUnits,
  runtimeSessions: MAX_RUNTIME_SESSIONS,
  maxSessionLifetimeSeconds: RUNTIME_SESSION_LIFETIME_SECONDS,
  runtimeVcpu: RUNTIME_VCPU,
  runtimeMemoryGb: RUNTIME_MEMORY_GB,
  vcpuHourPrice: RUNTIME_COMPUTE_PRICE.perVcpuHour,
  gbHourPrice: RUNTIME_COMPUTE_PRICE.perGbHour,
};

/**
 * Spend_Bound: the most one live run can cost, in US dollars.
 *
 * model calls x (input tokens x max input price + output tokens x max output price) / 1e6
 * + model calls x Guardrail text units per call x Guardrail price / 1000
 * + Runtime sessions x session lifetime x (vCPU x vCPU rate + GB x GB rate) / 3600.
 *
 * Guardrail text units per call are the input estimate in characters rounded up to whole units,
 * plus one unit for the capped output.
 */
export function spendBound(input: SpendBoundInput = DEFAULT_SPEND_BOUND_INPUT): number {
  const calls = input.maxRunInvocations * input.modelCallsPerInvocation;
  const tokens =
    (calls *
      (input.inputTokenEstimate * input.maxInputPricePerMTok +
        input.maxOutputTokens * input.maxOutputPricePerMTok)) /
    1e6;
  const unitsPerCall =
    Math.ceil((input.inputTokenEstimate * input.charsPerToken) / 1000) +
    Math.ceil((input.maxOutputTokens * input.charsPerToken) / 1000);
  const guardrail = (calls * unitsPerCall * input.guardrailPricePerThousandUnits) / 1000;
  const compute =
    (input.runtimeSessions *
      input.maxSessionLifetimeSeconds *
      (input.runtimeVcpu * input.vcpuHourPrice + input.runtimeMemoryGb * input.gbHourPrice)) /
    3600;
  return tokens + guardrail + compute;
}

/** Maximum number of synthetic invocation log records sent in one live run. */
export const MAX_SYNTHETIC_RECORDS = 60;

/** Maximum number of waits for an alarm state change in one live run. */
export const MAX_ALARM_WAITS = 4;
