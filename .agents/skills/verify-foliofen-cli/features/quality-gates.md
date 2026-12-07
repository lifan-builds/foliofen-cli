# Test, SPDX Legal & Release Quality Gates

## Sub-features
- Full Node built-in test suite (`npm test`)
- AGPL-3.0-only legal files & SPDX header audit (`npm run check:legal`)
- npm package manifest, private-path exclusion, secret scan, and optional `MYCHART_CLI_PUBLIC_DENYLIST` scan (`npm run check:release`)

## How to get to it (user POV)
Maintainers and GitHub Actions CI run all three gates on macOS and Ubuntu (Node 20 & 22) before merging or publishing a release.

## Driving it with CLI
```bash
npm test
npm run check:legal
npm run check:release
```
Verify: All three commands exit `0`; `check:legal` confirms all 5 legal files and tracked source SPDX headers; `check:release` confirms `npm pack --dry-run` excludes `.agents/`, `tests/`, `.awesome-mychart/`, and `browser_profiles/` with zero secret matches. When `MYCHART_CLI_PUBLIC_DENYLIST` is unset, no denylist terms are scanned; set `MYCHART_CLI_PUBLIC_DENYLIST="term1||term2"` (or a synthetic sentinel) to exercise the repository denylist scan.

## Gotchas
- `tests/pdf-text.test.mjs` expects Python with `pypdf` installed (CI installs `pypdf==6.9.2` on Python 3.12).
- `npm run check:release` scans tracked and untracked-unignored repository files via `git ls-files -co --exclude-standard`; run it only in a clean checkout with no untracked real exports (temporary `HOME` does not isolate the repository scan).
- `tests/repo-invariants.test.mjs` guards tracked `.env`, `.env.local*`, `.awesome-mychart/`, and `browser_profiles/` paths, and `check:release` scans packed files for credential patterns; passing these gates does not prove arbitrary screenshots or ad-hoc export files are absent from the working tree.
