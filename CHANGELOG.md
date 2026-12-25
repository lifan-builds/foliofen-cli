# Changelog

## 0.1.7

- Add native Option A `report_issue` as the 8th MCP tool (`foliofen-cli mcp`) and `foliofen-cli report-issue --json` CLI parity with two-step user confirmation, pre-filled GitHub issue URLs / authenticated `gh` submission, and zero cloud phone-home.
- Enforce a single boundary sanitizer with 16 KiB payload limits, auto-redacted `~/` diagnostics, and fail-fast hard-rejection of secrets, PII, raw home paths, and clinical PHI (MRN, DOB + identifier, clinical note excerpts, and patient portal IDs).
- Propagate rejected visit clinical-notes DOM evaluation errors cleanly in the sync runner, and streamline offline startup, record loading, and extraction.

## 0.1.6

- Check the portal origin before authentication and protect private data in JSON summaries.
- Keep lab trends separate for each patient.
- Add automated legal checks and a synthetic end-to-end verification suite.

## 0.1.5

- Add zero-latency background auto-update across CLI commands and `foliofen-cli mcp` stdio sessions, with detached npm/Homebrew upgrade workers and opt-out controls (`FOLIOFEN_NO_AUTO_UPDATE` / `FOLIOFEN_NO_UPDATE_CHECK`).
- Harden clinical lab/summary parsers, MCP stdio input/security boundaries, and canonical zero-`pull_request_target` CLA CI.

## 0.1.4

- Add `foliofen-cli mcp`, a zero-config local read-only `stdio` MCP server (JSON-RPC 2.0, zero network egress, zero disk writes) exposing `list_records`, `search_records`, `get_record`, `get_lab_trends`, `list_medications`, `list_visits`, and `get_visit_prep_brief`, plus `--demo` and `--patient-label-exact` scope locks.
- Add `foliofen-cli brief [--format md|json] [--days N] [--demo]` for longitudinal lab-trend tables, active medications and conditions summaries, recent visit notes digests, and factual doctor-visit prep questions over local JSON stores, JSONL exports, Markdown exports, or synthetic demo data.
- Replace `.github/workflows/cla.yml`'s `pull_request_target` trigger with checkout-free `pull_request` and `issue_comment` jobs compatible with GitHub's public-repository Actions policy.

## 0.1.3

- Add cached auto-update checks, the `foliofen-cli update` command, and interactive TTY update notices.
- Honor `.env` `AWESOME_MYCHART_URL` during `browser start`/`browser ensure` and fix global install instructions in CLI help and README.
- Improve sync resilience for bare note authorization, consult attestations, and visit restore races.
- Add tokenless npm OIDC Trusted Publishing release workflow and npm 12+ `check:release` compatibility.

## 0.1.2

- Relicensed as open source `AGPL-3.0-only` with Section 7 attribution terms (`LICENSE`, `ATTRIBUTION.md`); `foliofen-cli --version` prints the attribution. Contributions need a one-time CLA (`CLA.md`).
- Keep short signed visit notes and finish visit pagination cleanly; propagate `chmod` EPERM failures.

## 0.1.1

- Rename the product and executable to Foliofen CLI (`foliofen-cli`).
- Keep existing data paths, configuration, and historical export discovery compatible.
- Clarify independent ownership and MyChart compatibility.


## 0.1.0

First public beta of the scoped npm package.

- Installable `mychart-cli` executable for Node.js 20 or newer.
- Stable per-user data directory with legacy checkout compatibility.
- Offline synthetic demo.
- Private local file permissions for records and exports.
- Redacted machine-readable summaries and browser status output.
- GitHub CI, release packaging checks, and PHI-safe support templates.
