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
 */

/** Maximum number of governed harness invocations in one live run. */
export const MAX_HARNESS_INVOCATIONS = 2;

/** Maximum output tokens requested per harness invocation. */
export const MAX_OUTPUT_TOKENS_PER_INVOCATION = 64;

/** Maximum number of synthetic invocation log records sent in one live run. */
export const MAX_SYNTHETIC_RECORDS = 60;

/** Maximum number of waits for an alarm state change in one live run. */
export const MAX_ALARM_WAITS = 4;
