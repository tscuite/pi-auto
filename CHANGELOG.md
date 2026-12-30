# Changelog

## [0.2.0]

- Merge the local `auto/auto` flash/pro classifier router into this package (`src/router.ts`, `src/router-core.ts`,
  `src/redact.ts`, `tests/router.test.mjs`). Package renamed from `pi-copilot-auto` to `pi-auto`.
- Both `github-copilot/auto` and `auto/auto` load from the single `./src/index.ts` entry.

## [0.1.0]

- GitHub Copilot Auto model routing: `github-copilot/auto` and `github-copilot/auto-<model>`.
