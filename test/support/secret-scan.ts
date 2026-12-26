export type SecretKind =
  'account-id' | 'email' | 'access-key-id' | 'aws-secret-key' | 'jwt' | 'private-key';

export interface SecretFinding {
  readonly line: number;
  readonly kind: SecretKind;
}

export interface AllowedAddress {
  readonly address: string;
  readonly reason: string;
}

/** Addresses the Secret_Scan accepts outside the reserved domains. Each entry gives its reason. */
export const ALLOWED_ADDRESSES: readonly AllowedAddress[] = [
  // The contact in the npm deprecation notice of glob@7.2.3.
  { address: 'i@izs.me', reason: 'package author in the lockfile, generated' },
];

const ACCOUNT_CONTEXT_PATTERN =
  /(arn:aws[a-z-]*:[a-z0-9-]+:[a-z0-9-]*:|account(?: id)?\W{1,4}|-Account\s+)(\d{12})(?!\d)/gi;

// The last label must be letters, so package versions such as `name@1.2.3` are not addresses.
const EMAIL_PATTERN = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}(?![\w-])/g;

const ACCESS_KEY_ID_PATTERN = /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/;
// The variable name in any case, an optional closing quote, `=` or `:`, then the value up to a
// blank, quote, comma or semicolon.
const AWS_SECRET_KEY_PATTERN =
  /(?<![A-Za-z0-9_])aws_secret_access_key(?![A-Za-z0-9_])["']?\s*[:=][ \t]*["']?([^\s"'`,;]*)/gi;
const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/;
const PRIVATE_KEY_PATTERN = /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/;

const RESERVED_DOMAIN_PATTERN = /(?:^|\.)example\.(?:com|org|net)$/;
const RESERVED_TLD_PATTERN = /\.(?:test|example|invalid|localhost)$/;
const ANGLE_PLACEHOLDER_PATTERN = /<[^<>\s]+>/;

/** A Placeholder_ID: `123456789012`, `000000000000` or twelve copies of one digit. */
function isPlaceholderId(id: string): boolean {
  return id === '123456789012' || id === '000000000000' || /^(\d)\1{11}$/.test(id);
}

function hasAccountId(lineText: string): boolean {
  for (const match of lineText.matchAll(ACCOUNT_CONTEXT_PATTERN)) {
    const id = match[2];
    if (id !== undefined && !isPlaceholderId(id)) return true;
  }
  return false;
}

/**
 * True for an Allowed_Address: an address with a placeholder segment in angle brackets
 * (`<user>@<domain>`), an address at `example.com`, `example.org`, `example.net` or a subdomain,
 * an address under `.test`, `.example`, `.invalid` or `.localhost`, or an entry of `allow`.
 */
export function isAllowedAddress(address: string, allow: readonly AllowedAddress[]): boolean {
  if (ANGLE_PLACEHOLDER_PATTERN.test(address)) return true;
  const at = address.lastIndexOf('@');
  const domain = (at === -1 ? '' : address.slice(at + 1)).toLowerCase();
  if (RESERVED_DOMAIN_PATTERN.test(domain) || RESERVED_TLD_PATTERN.test(domain)) return true;
  const lower = address.toLowerCase();
  return allow.some((entry) => entry.address.toLowerCase() === lower);
}

/**
 * A placeholder secret key value: empty, `<...>`, an ellipsis, or a `$` reference such as
 * `$env:X` or `${X}`.
 */
function isPlaceholderSecretValue(value: string): boolean {
  return (
    value === '' || value.startsWith('<') || /^(?:\.{3,}|…)$/.test(value) || value.startsWith('$')
  );
}

function hasAwsSecretKey(lineText: string): boolean {
  for (const match of lineText.matchAll(AWS_SECRET_KEY_PATTERN)) {
    if (!isPlaceholderSecretValue(match[1] ?? '')) return true;
  }
  return false;
}

function hasDisallowedAddress(lineText: string, allow: readonly AllowedAddress[]): boolean {
  for (const match of lineText.matchAll(EMAIL_PATTERN)) {
    if (!isAllowedAddress(match[0], allow)) return true;
  }
  return false;
}

/**
 * Returns one finding per line and kind, in line order and then in the order of `SecretKind`.
 * Line numbers are 1-based.
 */
export function scanForSecrets(text: string, allow: readonly AllowedAddress[]): SecretFinding[] {
  const findings: SecretFinding[] = [];
  text.split(/\r\n|\n|\r/).forEach((lineText, index) => {
    const line = index + 1;
    if (hasAccountId(lineText)) findings.push({ line, kind: 'account-id' });
    if (hasDisallowedAddress(lineText, allow)) findings.push({ line, kind: 'email' });
    if (ACCESS_KEY_ID_PATTERN.test(lineText)) findings.push({ line, kind: 'access-key-id' });
    if (hasAwsSecretKey(lineText)) findings.push({ line, kind: 'aws-secret-key' });
    if (JWT_PATTERN.test(lineText)) findings.push({ line, kind: 'jwt' });
    if (PRIVATE_KEY_PATTERN.test(lineText)) findings.push({ line, kind: 'private-key' });
  });
  return findings;
}

/** Decodes UTF-16LE when the bytes start with FF FE, otherwise UTF-8. */
export function decodeTrackedFile(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  }
  return new TextDecoder('utf-8').decode(bytes);
}

/** One `path:line kind` per finding. Never includes the matched text. */
export function formatSecretFindings(
  findings: readonly { path: string; line: number; kind: SecretKind }[],
): string {
  return findings.map((f) => `${f.path}:${f.line} ${f.kind}`).join('\n');
}
