/** Result of a parser. No partial data on failure (Requirement 4.6). */
export type ParseResult<T> = { ok: true; data: T } | { ok: false; reason: string };
