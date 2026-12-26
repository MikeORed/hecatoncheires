---
inclusion: always
---

# Definition of Done

Before the last task of a spec is marked complete, confirm each item:

1. The Hygiene_Check passes (`pnpm test:synth`).
2. Each decision the spec made is added to the [Decisions_Doc](../../docs/product/decisions.md) under the next free Decision_ID, with `Question:`, `Decision:`, `Alternatives:`, `Decided:`, `Code:` and `Supersedes:` lines. A decision it supersedes in full is removed, or amended with an `Amended by:` line.
3. Where the delivered state changed, the [README](../../README.md) status line, the steering files and the [Architecture_Doc](../../docs/product/architecture.md) are updated.
4. Each deferral and each known gap the spec finds is added to the [Open_Items_Doc](../../docs/product/open-items.md) with its reason and revisit trigger.
5. Each row the spec closes is removed from the Open_Items_Doc. Git history keeps it.
