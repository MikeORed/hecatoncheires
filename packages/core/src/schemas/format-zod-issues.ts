import type { ZodError } from 'zod';

/**
 * Formats the issues of a failed parse as `path: message` strings, for example
 * `guardrail.outcome: Invalid enum value...` or `toolNames[1]: Expected string, received number`.
 * An issue at the root has the path `(root)`.
 *
 * Internal to `@hecaton/core` and not exported from `public-api.ts`. It formats the issues that
 * `readEnrichedInvocation` returns and the issues in the `ValidationError` details of the
 * Ops_Event factories, so both name paths the same way.
 */
export function formatZodIssues(error: ZodError): string[] {
  return error.issues.map((issue) => `${formatPath(issue.path)}: ${issue.message}`);
}

/** Renders an issue path as `guardrail.outcome` or `toolNames[1]`, and the empty path as `(root)`. */
export function formatPath(path: ReadonlyArray<string | number>): string {
  if (path.length === 0) {
    return '(root)';
  }
  return path
    .map((segment, index) => {
      if (typeof segment === 'number') {
        return `[${segment}]`;
      }
      return index === 0 ? segment : `.${segment}`;
    })
    .join('');
}
