/**
 * Fixed model-spend limits for one live-tier run.
 *
 * The only model spend in the live tier is the governed harness invoke. These constants keep
 * it to a handful of tiny invocations.
 *
 * The 3 US dollars per day figure (Live_Budget_Ceiling) is an upper bound this design stays
 * under. It is not an enforced limit: no spend-enforcement mechanism exists until the full
 * breaker set is built.
 */

/** Maximum number of governed harness invocations in one live run. */
export const MAX_HARNESS_INVOCATIONS = 2;

/** Maximum output tokens requested per harness invocation. */
export const MAX_OUTPUT_TOKENS_PER_INVOCATION = 64;
