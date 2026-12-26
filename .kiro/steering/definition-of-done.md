---
inclusion: always
---

# Definition of Done

Before a change is merged, confirm each item:

1. The Hygiene_Check passes (`pnpm test:synth`).
2. Each decision the change makes is added to the [Decisions_Doc](../../docs/product/decisions.md) under the next free Decision_ID, with `Question:`, `Decision:`, `Alternatives:`, `Decided:`, `Code:` and `Supersedes:` lines. A decision it supersedes in full is summarized in place under its ID with a pointer to the new one ([D145](../../docs/product/decisions.md#d145-context-hygiene-cull-specs-into-active-docs-sanitize-comments-at-each-phase-close)), never removed, or amended with an `Amended by:` line.
3. Where the delivered state changed, the [README](../../README.md) status line, the steering files and the [Architecture_Doc](../../docs/product/architecture.md) are updated.
4. Each deferral and each known gap the change finds is added to the [Open_Items_Doc](../../docs/product/open-items.md) with its reason and revisit trigger.
5. Each row the change closes is removed from the Open_Items_Doc. Git history keeps it.
6. The pull request carries one work item, and its description names each Decision_ID and Register_ID from items 2, 4 and 5 ([D144](../../docs/product/decisions.md#d144-a-pull-request-carries-one-work-item-and-names-its-decisions-and-register-rows)).
7. At a phase close, the [context hygiene pass](./context-hygiene.md) has run and the [context hygiene log](../../docs/product/context-hygiene-log.md) has a row for it ([D145](../../docs/product/decisions.md#d145-context-hygiene-cull-specs-into-active-docs-sanitize-comments-at-each-phase-close)).
