# Context hygiene log

One row per context hygiene pass, newest at the bottom. The pass is defined in [context-hygiene.md](../../.kiro/steering/context-hygiene.md) and decided in [D145](./decisions.md#d145-context-hygiene-cull-specs-into-active-docs-sanitize-comments-at-each-phase-close). Add a row at each phase close. Measure with git commands that read blobs (`git ls-tree -r -l`, `git grep -c`, `git diff --numstat`), so the numbers do not depend on a checkout. Label each number MEASURED or ESTIMATE, and write `not measured` rather than a guess. Tokens are bytes divided by 4, always an ESTIMATE.

Related: [README.md](./README.md), [decisions.md](./decisions.md), [open-items.md](./open-items.md).

| Date | Phase or merge | Before | After | Files | Lines | Tokens (ESTIMATE) | Comment lines removed | References rewritten or removed | Decisions resolved or summarized | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 2026-12-26 | Phase 3.1 close, pull request 14 (squash commit `fe4ace8`) | `b6fbe3a` | `fe4ace8` | Tracked: 846 to 809 (MEASURED). Text files: 785 to 774 (MEASURED). Spec folder: 143 to 0 (MEASURED) | Text files: 119,713 to 87,314 (MEASURED). Spec folder: 41,806 to 0 (MEASURED, 118 text files). Planning docs 3,210 (MEASURED) to product docs and operations docs 3,530 (MEASURED) | Text files: about 1,508,000 to about 892,000. Spec folder: about 652,000 to 0 (bytes 2,611,331 to 0, MEASURED) | About 833 lines removed from modified code files, 547 added back (ESTIMATE) | 563 lines naming a spec path, spec tag or spec requirement or task number in code, tests, scripts, workflows, hooks, README and steering, to 0 (MEASURED by pattern, see notes) | Decisions: 99 headings in the old decisions file, 138 in `docs/product/decisions.md` (MEASURED). Count resolved or summarized: not measured | See below |

Notes on the first row:

- The merge also carried feature work (the examples package split, the Runtime harness, spend controls), so the totals mix both. Specs, planning docs and the spec references are the cull. The code line totals are not.
- Text files are tracked files ending in `ts`, `tsx`, `md`, `json`, `js`, `yml`, `yaml`, `mjs`, `cjs`, `html`, `css` or `txt`, without the lockfile. Binary files are not counted.
- Comment lines: removed diff lines in modified `ts`, `tsx`, `js` and `mjs` files whose text starts with `//`, `/*` or `*`. That includes commented-out code and counts block comment continuation lines. Added comment lines are 547, so the net is about 286.
- Reference lines: `git grep -E` for a spec path, `Feature:` tag, a requirement number such as `3.2` or a task number, over `packages`, `test`, `scripts`, `.github`, `.kiro/hooks`, `README.md` and `.kiro/steering`. The pattern is a proxy, not a parse.
- Planning docs before: the two planning folders (5 text files, 614,550 bytes). Docs after: `docs/` (18 files, 427,751 bytes). The operations docs are new in this merge.
- The repo's own rule at the time deleted a superseded decision. D145 changes that to summarize in place.