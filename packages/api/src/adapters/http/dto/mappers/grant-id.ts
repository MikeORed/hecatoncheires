import { createHash } from 'node:crypto';

/**
 * Derives the grant ID for a Grant_Identity key, the output of `grantIdentityKey`.
 *
 * The ID is the first 128 bits of the SHA-256 of the key in UTF-8, written as a lowercase UUID
 * with the version nibble set to `7` and the variant bits set to `10`, so it matches `IdSchema`.
 * 122 hash bits remain. The ID is deterministic and not time-ordered: its leading 48 bits are hash
 * bits, not a timestamp. Equal keys give equal IDs, so a conditional ledger write can detect a
 * repeat grant.
 *
 * `grantIdentityKey` output is well-formed UTF-16 because `JSON.stringify` escapes lone
 * surrogates, so distinct keys hash distinct bytes. Treat the layout as stable: changing it
 * changes the ID that every identity maps to.
 */
export function deriveGrantId(identityKey: string): string {
  const hex = createHash('sha256').update(identityKey, 'utf8').digest('hex').slice(0, 32);
  // Keep the two low bits of nibble 16 and set its two high bits to 10, giving 8, 9, a, or b.
  const variant = ((parseInt(hex.charAt(16), 16) & 0x3) | 0x8).toString(16);
  const s = `${hex.slice(0, 12)}7${hex.slice(13, 16)}${variant}${hex.slice(17)}`;
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`;
}
