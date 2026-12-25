---
name: verify-foliofen-cli
description: "E2E verification for Foliofen CLI (demo/brief, isolated exports, stdio MCP, legal/release gates)."
disable-model-invocation: true
triggers: [user]
---

# Verify Foliofen CLI

Synthetic fixtures + isolated temp dirs only; never touch `.awesome-mychart/`, `browser_profiles/`, `.env`, or live portals.

```bash
node .agents/skills/verify-foliofen-cli/verify.mjs
```

Runs Launch (isolated `HOME`/`MYCHART_CLI_HOME`, offline), Doctor, Drive (demo/brief, seeded exports, stdio MCP, `npm test`, `check:legal`, `check:release`; `--skip-gates` skips npm), writes proof to `$FF_EVIDENCE` (or temp dir), and cleans scratch.

- Never run `browser`/`sync` during verification.
- For `report_issue` / `foliofen-cli report-issue`, always draft with `confirmedByUser: false` first, confirm the exact draft with the user before submitting, and never include PHI, secrets, PII, or raw home paths.
- `check:release` scans the working tree; run on a clean checkout.
