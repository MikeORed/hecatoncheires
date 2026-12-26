---
inclusion: always
---

# Definition of Done

Before the last task of a spec is marked complete, confirm each item:

1. The Hygiene_Check passes (`pnpm test:synth`, or the hygiene test alone).
2. Each decision the spec made has a section appended to `docs/product/decisions.md`.
3. Where the delivered state changed, the README status table and the product documents (`docs/product/`) are updated.
4. Each deferral is recorded with its reason and a target phase or a revisit trigger.
5. Each known gap found during the spec is recorded in `docs/product/open-items.md`.

This applies to specs created after it lands. Closed specs are not reopened to meet it.
