import type { ToolAction } from '../../constants/telemetry.js';
import type { ResolvedCatalogEntry } from '../../schemas/telemetry-config.schema.js';

/**
 * True when `name` matches `pattern`. `*` matches any run of characters, including none.
 * Every other character is literal. Case sensitive. No regular expression is used.
 *
 * Iterative two-pointer scan with one saved star position: O(pattern length x name length)
 * in the worst case, no recursion.
 */
export function matchToolPattern(pattern: string, name: string): boolean {
  let p = 0;
  let n = 0;
  let starP = -1;
  let starN = 0;

  while (n < name.length) {
    if (p < pattern.length && pattern[p] === '*') {
      starP = p;
      starN = n;
      p++;
    } else if (p < pattern.length && pattern[p] === name[n]) {
      p++;
      n++;
    } else if (starP !== -1) {
      p = starP + 1;
      starN++;
      n = starN;
    } else {
      return false;
    }
  }
  while (p < pattern.length && pattern[p] === '*') p++;
  return p === pattern.length;
}

/** The action of one tool name: `trip` if any matching entry is `trip`, else `notify` if any matches, else null. */
export function classifyTool(
  name: string,
  catalog: readonly ResolvedCatalogEntry[],
): ToolAction | null {
  let result: ToolAction | null = null;
  for (const entry of catalog) {
    if (!matchToolPattern(entry.pattern, name)) continue;
    if (entry.action === 'trip') return 'trip';
    result = 'notify';
  }
  return result;
}

export interface ToolClassification {
  readonly notifyToolCount: number;
  readonly tripToolCount: number;
}

/** Counts one action per list entry. A name used twice counts twice. */
export function classifyTools(
  toolNames: readonly string[],
  catalog: readonly ResolvedCatalogEntry[],
): ToolClassification {
  let notifyToolCount = 0;
  let tripToolCount = 0;
  for (const name of toolNames) {
    const action = classifyTool(name, catalog);
    if (action === 'trip') tripToolCount++;
    else if (action === 'notify') notifyToolCount++;
  }
  return { notifyToolCount, tripToolCount };
}
