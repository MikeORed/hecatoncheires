# Root tests

Cross-package tests live in five folders: `synth/` (template and repository checks run by `pnpm test:synth`), `contract/` (the web client against the api schemas), `support/` (shared helpers and their tests), `live/` (the live tier against an `itest*` stage) and `fixtures/` (recorded invocation logs).

The per-file list with each file's feature group is not written yet.
