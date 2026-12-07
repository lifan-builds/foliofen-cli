# Isolated Synthetic Store, Records & Exports

## Sub-features
- Private-permission store write (`JsonMedicalStore`) in temp `MYCHART_CLI_HOME`
- Scoped record listing and single-record inspection (`records list`, `records show`)
- JSONL/Markdown export with path redaction and JSONL structural audit (`export jsonl`, `export inspect`, `export markdown`)

## How to get to it (user POV)
A user queries stored records and exports clean Markdown or chunked JSONL files locally while keeping output paths redacted in `--json-summary`.

## Driving it with CLI
```bash
node --input-type=module -e '
import { buildSyntheticClinicalDemoStore } from "./src/core/demo.js";
import { JsonMedicalStore } from "./src/storage/json-store.js";
const demo = buildSyntheticClinicalDemoStore();
await new JsonMedicalStore({ storePath: process.argv[1] }).writeStore({
  records: demo.records,
  indexCards: demo.cards,
  syncMetadata: demo.syncMetadata,
});
' "$FF_SCRATCH/data/store.json"

env HOME="$FF_SCRATCH/home" MYCHART_CLI_HOME="$FF_SCRATCH/data" DISABLE_AUTOUPDATER=1 FOLIOFEN_NO_UPDATE_CHECK=1 \
  node src/cli.mjs records list --json > "$FF_EVIDENCE/records-list.json"
env HOME="$FF_SCRATCH/home" MYCHART_CLI_HOME="$FF_SCRATCH/data" DISABLE_AUTOUPDATER=1 FOLIOFEN_NO_UPDATE_CHECK=1 \
  node src/cli.mjs records show --id synthetic-lab-2026-01-15 --json > "$FF_EVIDENCE/record-show.json"
env HOME="$FF_SCRATCH/home" MYCHART_CLI_HOME="$FF_SCRATCH/data" DISABLE_AUTOUPDATER=1 FOLIOFEN_NO_UPDATE_CHECK=1 \
  node src/cli.mjs export jsonl --all --output "$FF_SCRATCH/export.jsonl" --json-summary > "$FF_EVIDENCE/export-jsonl-summary.json"
env HOME="$FF_SCRATCH/home" MYCHART_CLI_HOME="$FF_SCRATCH/data" DISABLE_AUTOUPDATER=1 FOLIOFEN_NO_UPDATE_CHECK=1 \
  node src/cli.mjs export inspect "$FF_SCRATCH/export.jsonl" --json > "$FF_EVIDENCE/export-inspect.json"
env HOME="$FF_SCRATCH/home" MYCHART_CLI_HOME="$FF_SCRATCH/data" DISABLE_AUTOUPDATER=1 FOLIOFEN_NO_UPDATE_CHECK=1 \
  node src/cli.mjs export markdown --all --output "$FF_SCRATCH/export.md" --json-summary > "$FF_EVIDENCE/export-md-summary.json"
```
Verify: All commands exit `0`; `records-list.json` returns 8 synthetic records; `record-show.json` returns `id === "synthetic-lab-2026-01-15"`; both export summaries redact `outputPath` to `"[private output path]"` with `recordCount === 8`; and `export-inspect.json` reports `recordCount === 8`, `chunkCount === 8`, and `duplicateCounts.totalDuplicateRecords === 0`.

## Gotchas
- Keep all generated `.jsonl` and `.md` export files inside `$FF_SCRATCH` so they are removed on cleanup and never land in the git working tree.
- Never omit `--all` or a date filter when testing against historical synthetic dates, or default freshness/date-range filters may exclude older fixtures.
