import { existsSync } from 'node:fs';
import { join } from 'node:path';

/** CDK context key that turns the Web stack on (D85). */
export const WEB_FLAG_CONTEXT_KEY = 'deployWeb';

/** True only for boolean true or the string 'true', as CLI context arrives as a string. */
export function resolveWebFlag(raw: unknown): boolean {
  return raw === true || raw === 'true';
}

/** Throws when the Web stack is requested on prod. The message names the stage and `deployWeb`. */
export function assertWebStage(stage: string): void {
  if (stage === 'prod') {
    throw new Error(`The Web stack is not available on stage ${stage} (${WEB_FLAG_CONTEXT_KEY})`);
  }
}

/** Returns `dir` when `dir/index.html` exists, else throws naming the build command. */
export function assertSiteBuild(dir: string): string {
  if (!existsSync(join(dir, 'index.html'))) {
    throw new Error(`No SPA build at ${dir}. Run pnpm --filter @hecaton/web build first.`);
  }
  return dir;
}

/** The Content-Security-Policy value of the hosted site (D89). `authDomainUrl` may be a token. */
export function contentSecurityPolicy(input: { region: string; authDomainUrl: string }): string {
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data:",
    "font-src 'self' data:",
    `connect-src 'self' https://cognito-idp.${input.region}.amazonaws.com ${input.authDomainUrl}`,
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
    "form-action 'self'",
  ].join('; ');
}
