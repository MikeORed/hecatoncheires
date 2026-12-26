/** Result of a parser. No partial data on failure. */
export type ParseResult<T> = { ok: true; data: T } | { ok: false; reason: string };
