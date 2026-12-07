# Read-Only Stdio MCP Server & Tool Catalog

## Sub-features
- JSON-lines stdio `initialize` handshake with `serverInfo` and Section 7 attribution
- `tools/list` exposing all 7 strictly read-only clinical tools
- `resources/list` exposing `foliofen://brief/markdown` and `foliofen://brief/json`
- Synthetic `tools/call` (`get_lab_trends`) returning structured lab trends

## How to get to it (user POV)
An MCP host launches `foliofen-cli mcp --demo` (or points it at a local store), discovers the read-only tool/resource catalog, and queries lab trends or visit-prep briefs with zero stdout noise.

## Driving it with stdio JSON-RPC
```bash
printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"verify","version":"1"}}}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}' \
  '{"jsonrpc":"2.0","id":3,"method":"resources/list","params":{}}' \
  '{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"get_lab_trends","arguments":{"onlyOutOfRange":true}}}' \
  | env HOME="$FF_SCRATCH/home" MYCHART_CLI_HOME="$FF_SCRATCH/data" DISABLE_AUTOUPDATER=1 FOLIOFEN_NO_UPDATE_CHECK=1 \
    node src/cli.mjs mcp --demo \
  > "$FF_EVIDENCE/mcp-demo.jsonl"
```
Verify: Process exits `0`, stdout contains exactly 4 valid JSON-RPC lines with zero non-JSON noise, `initialize` carries `Based on Foliofen CLI by lifan-builds` in `instructions`, `tools/list` returns all 7 tools (`list_records`, `search_records`, `get_record`, `get_lab_trends`, `list_medications`, `list_visits`, `get_visit_prep_brief`), `resources/list` returns both `foliofen://brief/*` URIs, and `get_lab_trends` returns `isError: false` with 2 out-of-range analytes.

## Gotchas
- Never log non-JSON text to stdout in `mcp` mode, and always pass `DISABLE_AUTOUPDATER=1 FOLIOFEN_NO_UPDATE_CHECK=1` to keep verification offline and deterministic.
- Starting `mcp` without `--demo` locks out `demo: true` tool arguments by design; always start the server with `--demo` when testing synthetic fixtures.
