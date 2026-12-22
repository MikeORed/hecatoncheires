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

/** Maximum number of synthetic invocation log records sent in one live run. */
export const MAX_SYNTHETIC_RECORDS = 60;

/** Maximum number of waits for an alarm state change in one live run. */
export const MAX_ALARM_WAITS = 4;
