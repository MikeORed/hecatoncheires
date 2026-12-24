import { z } from 'zod';

/** The values the SPA needs at runtime. No secret, account ID or token (D48, D69). */
export const RuntimeConfigSchema = z
  .object({
    stage: z.string().regex(/^[a-z][a-z0-9-]{0,24}$/),
    region: z.string().regex(/^[a-z]{2}(-[a-z]+)+-\d$/),
    userPoolId: z.string().regex(/^[a-z]{2}(-[a-z]+)+-\d_[A-Za-z0-9]+$/),
    clientId: z.string().regex(/^[A-Za-z0-9]{1,128}$/),
    authDomainUrl: z.string().url().startsWith('https://'),
    apiBasePath: z.literal('/api'),
  })
  .strict()
  .refine((c) => c.userPoolId.startsWith(`${c.region}_`), {
    path: ['userPoolId'],
    message: 'userPoolId is not in region',
  });

export type RuntimeConfig = z.infer<typeof RuntimeConfigSchema>;

export type ParseRuntimeConfigResult =
  { ok: true; config: RuntimeConfig } | { ok: false; field: string; message: string };

/** Ok with the config, or the first invalid field path and its message. Pure. */
export function parseRuntimeConfig(input: unknown): ParseRuntimeConfigResult {
  const parsed = RuntimeConfigSchema.safeParse(input);
  if (parsed.success) {
    return { ok: true, config: parsed.data };
  }
  const issue = parsed.error.issues[0];
  const field =
    issue.code === 'unrecognized_keys'
      ? (issue.keys[0] ?? 'config.json')
      : issue.path.length > 0
        ? issue.path.join('.')
        : 'config.json';
  return { ok: false, field, message: issue.message };
}
