---
name: verify-foliofen-cli
description: "End-to-end verification for Foliofen CLI (Node CLI, synthetic demo & clinical brief, isolated store exports, stdio MCP server, and release/legal gates). Use whenever proving behavior changes in foliofen-cli."
disable-model-invocation: true
triggers: [user]
---

# Verify Foliofen CLI

Foliofen CLI is local-first and PHI-hygienic: never touch the user's live `.awesome-mychart/` store, `browser_profiles/`, `.env`, credentials, or real portals; verify exclusively with synthetic fixtures and isolated temporary paths.

## Launch

Create private temporary evidence and scratch directories and disable background update checks:

```bash
export FF_EVIDENCE="$(mktemp -d "${TMPDIR:-/tmp}/verify-ff-evidence.XXXXXX")"
export FF_SCRATCH="$(mktemp -d "${TMPDIR:-/tmp}/verify-ff-scratch.XXXXXX")"
mkdir -p "$FF_SCRATCH/home" "$FF_SCRATCH/data"
export DISABLE_AUTOUPDATER=1
export FOLIOFEN_NO_UPDATE_CHECK=1
```

Prefer `node src/cli.mjs` from the repository root (matching `package.json` `bin["foliofen-cli"]`). Always prefix CLI invocations with `env HOME="$FF_SCRATCH/home" MYCHART_CLI_HOME="$FF_SCRATCH/data"` so checkout-local `.awesome-mychart/` or `browser_profiles/` directories never take precedence. Repository gates (`npm test`, `npm run check:legal`, `npm run check:release`) inherit the shell environment and rely on their own synthetic test fixtures and clean-checkout checks.

## Doctor

```bash
env HOME="$FF_SCRATCH/home" MYCHART_CLI_HOME="$FF_SCRATCH/data" DISABLE_AUTOUPDATER=1 FOLIOFEN_NO_UPDATE_CHECK=1 \
  node src/cli.mjs --version > "$FF_EVIDENCE/version.txt"
env HOME="$FF_SCRATCH/home" MYCHART_CLI_HOME="$FF_SCRATCH/data" DISABLE_AUTOUPDATER=1 FOLIOFEN_NO_UPDATE_CHECK=1 \
  node src/cli.mjs --help > "$FF_EVIDENCE/help.txt"
env HOME="$FF_SCRATCH/home" MYCHART_CLI_HOME="$FF_SCRATCH/data" DISABLE_AUTOUPDATER=1 FOLIOFEN_NO_UPDATE_CHECK=1 \
  node src/cli.mjs records list --json > "$FF_EVIDENCE/empty-records.json"
```
Verify exit code `0`, `Based on Foliofen CLI by lifan-builds` attribution in `version.txt`, full subcommand usage in `help.txt`, and `[]` in `empty-records.json` (confirming empty-store isolation without touching checkout-local state).

## Drive

- **Synthetic demo & clinical brief:** Run `node src/cli.mjs demo`, `node src/cli.mjs brief --demo --format md`, and `node src/cli.mjs brief --demo --format json` under the isolated env and verify deterministic synthetic output (`demo: true`, 8 synthetic records, 4 lab trends, 2 medications, 2 visits, 5 visit-prep questions).
- **Isolated synthetic store & export pipeline:** Seed `$FF_SCRATCH/data/store.json` from `buildSyntheticClinicalDemoStore()`, then run `records list --json`, `records show --id synthetic-lab-2026-01-15 --json`, `export jsonl --all --output "$FF_SCRATCH/export.jsonl" --json-summary`, `export inspect "$FF_SCRATCH/export.jsonl" --json`, and `export markdown --all --output "$FF_SCRATCH/export.md" --json-summary`, confirming exit `0`, redacted `[private output path]`, and 8 exported records/chunks.
- **Stdio MCP server (`mcp --demo`):** Pipe JSON-RPC `initialize` + `tools/list` + `resources/list` + `tools/call` (`get_lab_trends`) into `node src/cli.mjs mcp --demo` and verify all 7 read-only tools, 2 brief resources, `Based on Foliofen CLI` attribution, and zero stdout noise.
- **Test, legal & release gates:** `npm test`, `npm run check:legal`, `npm run check:release`.

See [features/README.md](features/README.md) for per-feature user POV flows.

## Evidence

Store outputs in `$FF_EVIDENCE/`:
- `version.txt`, `help.txt`, `empty-records.json` (identity, attribution & empty-store isolation)
- `demo.txt`, `brief-demo.md`, `brief-demo.json` (synthetic demo & clinical brief)
- `records-list.json`, `record-show.json`, `export-jsonl-summary.json`, `export-inspect.json`, `export-md-summary.json` (isolated store & export checks)
- `mcp-demo.jsonl` (proving `initialize`, `tools/list`, `resources/list`, and `tools/call` over stdio)

## Cleanup

```bash
rm -rf "$FF_SCRATCH"
ls -la "$FF_EVIDENCE"
```
Confirm `$FF_EVIDENCE` survives teardown and zero stray temp store or export remains.
