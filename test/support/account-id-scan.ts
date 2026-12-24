export interface AccountIdFinding {
  readonly line: number;
}

const CONTEXT_PATTERN =
  /(arn:aws[a-z-]*:[a-z0-9-]+:[a-z0-9-]*:|account(?: id)?\W{1,4}|-Account\s+)(\d{12})(?!\d)/gi;

function isPlaceholderId(id: string): boolean {
  return id === '123456789012' || id === '000000000000' || /^(\d)\1{11}$/.test(id);
}

/** Returns the 1-based line numbers that hold a non-placeholder account ID in an AWS context. */
export function scanForAccountIds(text: string): AccountIdFinding[] {
  const findings: AccountIdFinding[] = [];
  const lines = text.split(/\r\n|\n|\r/);
  lines.forEach((lineText, index) => {
    for (const match of lineText.matchAll(CONTEXT_PATTERN)) {
      const id = match[2];
      if (id !== undefined && !isPlaceholderId(id)) {
        findings.push({ line: index + 1 });
        break;
      }
    }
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

/** One `path:line` per entry. Never includes the matched digits. */
export function formatAccountIdFindings(
  findings: ReadonlyArray<{ path: string; line: number }>,
): string {
  return findings.map((f) => `${f.path}:${f.line}`).join('\n');
}
