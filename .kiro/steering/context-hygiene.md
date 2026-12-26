---
inclusion: manual
---

# Context hygiene

Agents read this repository, so stale material misleads them. An old spec that contradicts the code, describes a change nobody cares about now, or repeats what a document already says costs tokens and sends an agent the wrong way. It also adds mass to every search.

## The rule

Specs are scaffolding. The active documents are the source of truth: the [product docs](../../docs/product/README.md) (architecture, decisions, open items, diagrams) and the [operations docs](../../docs/operations/README.md) (runbooks, service limits). Content that has settled moves into the active documents, and the spec that held it is deleted. Git history keeps the deleted spec, as it keeps removed rows of the open items.

## When

At each phase close, before the closing pull request merges. [D145](../../docs/product/decisions.md#d145-context-hygiene-cull-specs-into-active-docs-sanitize-comments-at-each-phase-close) records the choice.

## Steps

1. Merge settled spec content into the active documents: the design into architecture, each choice into decisions, each deferral or gap into open items, each procedure into a runbook.
2. Delete each spec that is now superseded, in the spec folder and anywhere else.
3. Resolve decisions without dropping them. Keep the ID forever, because code and documents cite it. Never renumber. Summarize a resolved entry in place with a pointer to the document that now holds the rule, and keep its why and its alternatives.
4. Sanitize comments (policy below).
5. Fix every reference to a deleted spec, in code, tests, scripts, hooks, workflows and documents.
6. Run the docs and reference checks (`pnpm test:synth`).
7. Add a row to the [context hygiene log](../../docs/product/context-hygiene-log.md) with the before and after numbers. Label each number measured or estimate.

## Comment policy

- Keep a comment that says why: a constraint, a trap, a reason the obvious code is wrong.
- Remove a comment that restates the code.
- Never cite a deleted spec, or a requirement, task or property number of one. A comment may cite a decision ID or an active document.
- Update or remove a comment tied to a spec-specific requirement or attribute.

Verification for a comment-only edit: compile or type-check before and after, and confirm the emitted output is identical once comments are stripped. Then run the test suite, as the definition of done requires.

## Do not cull

- Decision entries. Summarize them, never drop them.
- Open item rows that are still open.
- Runbooks.
- Anything a test reads. Search the tests for the path or text first.
