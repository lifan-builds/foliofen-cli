# Synthetic Demo & Clinical Brief

## Sub-features
- Zero-network synthetic JSONL demo (`demo`)
- Longitudinal doctor-visit prep brief in Markdown (`brief --demo --format md`)
- Structured JSON clinical brief (`brief --demo --format json`)

## How to get to it (user POV)
A user previews Foliofen CLI's record format and visit-prep brief without connecting a browser, logging into a portal, or reading real patient records.

## Driving it with CLI
```bash
env HOME="$FF_SCRATCH/home" MYCHART_CLI_HOME="$FF_SCRATCH/data" DISABLE_AUTOUPDATER=1 FOLIOFEN_NO_UPDATE_CHECK=1 \
  node src/cli.mjs demo > "$FF_EVIDENCE/demo.txt"
env HOME="$FF_SCRATCH/home" MYCHART_CLI_HOME="$FF_SCRATCH/data" DISABLE_AUTOUPDATER=1 FOLIOFEN_NO_UPDATE_CHECK=1 \
  node src/cli.mjs brief --demo --format md > "$FF_EVIDENCE/brief-demo.md"
env HOME="$FF_SCRATCH/home" MYCHART_CLI_HOME="$FF_SCRATCH/data" DISABLE_AUTOUPDATER=1 FOLIOFEN_NO_UPDATE_CHECK=1 \
  node src/cli.mjs brief --demo --format json > "$FF_EVIDENCE/brief-demo.json"
```
Verify: All three commands exit `0`; `demo.txt` reports `Records: 2` and `JSONL chunks: 2`; `brief-demo.md` starts with `# Foliofen Clinical Brief`; and `brief-demo.json` parses cleanly with `demo === true`, `scope.totalMatchingRecords === 8`, 4 lab trends, 2 medications, 2 visits, and 5 visit-prep questions.

## Gotchas
- Always override `HOME` and `MYCHART_CLI_HOME` together; without `MYCHART_CLI_HOME`, `resolveMyChartPaths()` falls back to checkout-local `.awesome-mychart/store.json` if present.
- Never run `browser start`, `browser check`, `browser validate`, `browser ensure`, or `sync` during verification.
