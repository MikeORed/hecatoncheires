/**
 * An ISO instant as `YYYY-MM-DD HH:MM:SS UTC`. The screens show UTC so every operator reads the
 * same time as the API, the ledger and CloudWatch. Text that does not parse is returned as is.
 */
export function formatInstant(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  return `${new Date(ms).toISOString().slice(0, 19).replace('T', ' ')} UTC`;
}

const ACTOR = /^(user|machine):(.+)$/;

/**
 * A `grantedBy` value as a short label. The API writes `{kind}:{sub}` (D60); the `sub` is a UUID,
 * so the label keeps the kind and the first 8 characters. Legacy free-text actors stay as they are.
 */
export function formatActor(grantedBy: string): string {
  const m = ACTOR.exec(grantedBy);
  if (m === null) return grantedBy;
  const id = m[2];
  return id.length > 8 ? `${m[1]} ${id.slice(0, 8)}…` : `${m[1]} ${id}`;
}
