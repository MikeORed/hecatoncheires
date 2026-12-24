/** CDK context key of the Admin_User address: `-c adminEmail=<address>`. */
export const ADMIN_EMAIL_CONTEXT_KEY = 'adminEmail';

// shortcut: a pragmatic shape check (one "@", a dotted domain, no whitespace), not RFC 5322;
// Cognito sends the invitation and rejects anything it cannot deliver to.
const EMAIL_SHAPE = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/;

/**
 * Admin_User address for a stage. Returns undefined for an `itest*` stage (no admin user there).
 * Every other stage needs a valid address and the call throws without it. The message names the
 * context key and the stage and never repeats the value.
 */
export function resolveAdminEmail(stage: string, raw: unknown): string | undefined {
  if (stage.startsWith('itest')) return undefined;
  if (typeof raw === 'string') {
    const value = raw.trim();
    if (EMAIL_SHAPE.test(value)) return value;
  }
  throw new Error(
    `${ADMIN_EMAIL_CONTEXT_KEY} context value is required for stage ${stage} and must be an email address`,
  );
}
