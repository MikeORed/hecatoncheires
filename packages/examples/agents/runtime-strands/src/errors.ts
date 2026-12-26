export type ErrorResponse =
  | { readonly status: 403; readonly body: { readonly error: 'access-denied' } }
  | {
      readonly status: 424;
      readonly body: { readonly error: 'model-error'; readonly errorName: string };
    };

const ACCESS_DENIED = 'AccessDeniedException';
const SAFE_NAME = /^[A-Za-z][A-Za-z0-9_.-]{0,99}$/;

function nameOf(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const name = (value as { name?: unknown }).name;
  return typeof name === 'string' ? name : undefined;
}

function causeOf(value: unknown): unknown {
  if (typeof value !== 'object' || value === null) return undefined;
  return (value as { cause?: unknown }).cause;
}

/**
 * Maps a model error to a response (K10, K12). Never 5xx, and never the message: only the
 * error class name leaves the agent.
 */
export function toErrorResponse(err: unknown): ErrorResponse {
  const cause = causeOf(err);
  if (nameOf(err) === ACCESS_DENIED || nameOf(cause) === ACCESS_DENIED) {
    return { status: 403, body: { error: 'access-denied' } };
  }
  const raw = cause instanceof Error ? nameOf(cause) : nameOf(err);
  const errorName = raw !== undefined && SAFE_NAME.test(raw) ? raw : 'UnknownError';
  return { status: 424, body: { error: 'model-error', errorName } };
}
