import { z } from 'zod';

export const ActorSchema = z
  .object({
    kind: z.enum(['user', 'machine']),
    sub: z.string().min(1),
    username: z.string().min(1).optional(),
  })
  .strict();

/** The verified caller of a write. `username` stays in memory and is never persisted. */
export type Actor = z.infer<typeof ActorSchema>;

/** `{kind}:{sub}`. Never includes the username. */
export function formatActor(actor: Actor): string {
  return `${actor.kind}:${actor.sub}`;
}
