# Foliofen CLI

Foliofen CLI is an independent, local-first command-line tool for exporting
records that you can already view in a MyChart® patient portal. It uses a dedicated
Chrome profile, keeps credentials and records on your computer, and exports
Markdown or JSONL for workflows you control.

- **Overview & Custody Architecture:** [https://clifan.com/foliofen-cli/](https://clifan.com/foliofen-cli/)
- **npm Package:** [`@lifan-builds/foliofen-cli`](https://www.npmjs.com/package/@lifan-builds/foliofen-cli)

This is a public beta for macOS and Google Chrome. MyChart portals differ, so a
workflow that works on one hospital's portal may need adaptation on another.
MyChart is a registered trademark of Epic Systems Corporation. Foliofen is not
affiliated with, endorsed by, or sponsored by Epic Systems Corporation or any
health care provider.
It does not provide medical advice.

## Try it without a portal account

```bash
npx @lifan-builds/foliofen-cli demo
npx @lifan-builds/foliofen-cli brief --demo
npx @lifan-builds/foliofen-cli mcp --demo
```

After npm downloads the package, all demo modes are deterministic and synthetic. They do not start Chrome, access the
network, create a browser profile, or write a record store.

## Install

Node.js 20 or newer and Google Chrome are required.

```bash
npm install --global @lifan-builds/foliofen-cli
foliofen-cli --help
```

For source development:

```bash
git clone https://github.com/lifan-builds/foliofen-cli.git
cd foliofen-cli
npm install
npm install --global .
foliofen-cli demo
```

### Updating

Check for or install the latest release:

```bash
foliofen-cli update --check
foliofen-cli update
```

CLI commands and the MCP server check for new releases in the background at most once every 12 hours (cached in `~/.cache/foliofen-cli/update-check.json`, zero clinical data sent) and automatically apply updates in a detached background process for writable `npx`, `npm`, `pnpm`, and `yarn` installs (never touching `git` checkouts, Homebrew formulas, or read-only system prefixes). Set `DISABLE_AUTOUPDATER=1` or `FOLIOFEN_NO_AUTO_UPDATE=1` to disable automatic background installs, or `FOLIOFEN_NO_UPDATE_CHECK=1` / `NO_UPDATE_NOTIFIER=1` to disable update checks altogether.

## Configure

Set the portal URL in your shell or in the default private data directory:

```bash
mkdir -p "$HOME/Library/Application Support/mychart-cli"
cp "$(npm root --global)/@lifan-builds/foliofen-cli/.env.example" "$HOME/Library/Application Support/mychart-cli/.env"
chmod 600 "$HOME/Library/Application Support/mychart-cli/.env"
```

Then edit the file and set:

```dotenv
AWESOME_MYCHART_URL=https://mychart.example.org/mychart/Home
```

You can log in manually in the dedicated Chrome window. Username and password
variables are optional and used only when you explicitly pass `--login`.

`MYCHART_CLI_HOME` or `--data-dir PATH` changes the private data directory.
Explicit `--store`, `--profile`, and `--env-file` paths take precedence. An
existing source checkout with `.awesome-mychart/store.json` or the legacy
browser profile continues to use that location without moving anything.

## First sync

Start the visible browser harness:

```bash
foliofen-cli browser start --visible
```

Log in and complete MFA or device verification yourself. Keep that terminal
open, then use another terminal:

```bash
foliofen-cli browser validate
foliofen-cli sync \
  --categories visits,test-results \
  --require-active-patient "Demo Child"
```

Use `--categories imaging` when the portal exposes radiology results through
the imaging view.

Use the exact chart-owner label shown by MyChart for
`--require-active-patient`. This validation happens before the store changes.
When an export also receives this option, it implicitly applies the same exact
patient-label filter unless `--patient`, `--patient-label-exact`, or
`--patient-key` is supplied. Empty patient filters do not disable that default,
so shared stored records and `--since-last-pull` state remain patient-scoped.

## Read and export records

```bash
foliofen-cli records list --category test-results
foliofen-cli export jsonl --latest-day --output ./records.jsonl
foliofen-cli export jsonl --all --patient-label-exact "Demo Patient" \
  --source-host mychart.example.org --output ./demo-records.jsonl
foliofen-cli export markdown --latest-day --output ./records.md
foliofen-cli export inspect ./records.jsonl
```

JSONL is the machine-facing format. It starts with a manifest and then writes
record metadata and deterministic text chunks. Markdown is intended for human
review. Both formats can contain sensitive medical information.

`--json-summary` prints metadata such as counts, date range, completion state,
category totals, covered-route skips, and storage replacement reasons. It omits
patient names, clinical titles, raw portal text, queries, and source hosts.

Freshness and completion claims apply only to the categories and portal
surfaces requested for that sync. A safe `visits,test-results` sync does not
establish coverage of messages, general documents, or other unrequested portal
surfaces.

Patient labels can be shared across portals in one local store. Use
`--source-host` when a patient label such as `Demo Patient` must stay restricted to a
specific MyChart origin; the host is included in incremental pull-state scope.

## Longitudinal clinical brief (`foliofen-cli brief`)

Generate a longitudinal lab-trend table, active medications and conditions summary, recent visit notes digest, and factual doctor-visit prep questions directly from your local store or an exported `.jsonl`/`.md` file:

```bash
# Render a Markdown brief from your local store
foliofen-cli brief

# Scope to the last 180 days or a specific patient, or emit structured JSON
foliofen-cli brief --days 180 --format md
foliofen-cli brief --format json --patient-label-exact "Demo Patient"
foliofen-cli brief --store ./records.jsonl --output ./visit-prep.md

# Preview with deterministic synthetic records (zero PHI, zero disk/network I/O)
foliofen-cli brief --demo
```

What `brief` computes locally with deterministic parsing (no embedded LLM or network calls):

- **Longitudinal lab-trend table:** chronological observations per analyte, deltas vs. prior and baseline results, reference-range flags (`High`, `Low`, `Critical`, `Abnormal`), and directional trends (`↑ rising`, `↓ falling`, `→ stable`, `— single`).
- **Active medications & conditions:** deduplicated active medications (with dosing instructions and start dates) alongside active health-summary/problem-list items.
- **Recent visit notes digest:** newest-first encounter notes with authoring clinician, assessment/plan highlights, and documented follow-up intervals.
- **Structured doctor-visit prep questions:** prioritized, record-grounded questions (`lab-trend`, `medication`, `visit-followup`) citing exact dates and values to review with your care team.

## Local read-only MCP server (`foliofen-cli mcp`)

Expose your local store (or an exported `.jsonl`/`.md` file) to MCP-compatible clients such as Claude Desktop, Claude Code, Antigravity, and Codex over JSON-RPC 2.0 `stdio`:

```bash
# Serve the default local store strictly read-only over stdio
foliofen-cli mcp

# Lock to one patient chart or an exported JSONL snapshot
foliofen-cli mcp --patient-label-exact "Demo Patient"
foliofen-cli mcp --store ./records.jsonl

# Test end-to-end with synthetic longitudinal records (no real PHI)
npx -y @lifan-builds/foliofen-cli mcp --demo
```

Example MCP client configuration (`claude_desktop_config.json` / `mcp_config.json`):

```json
{
  "mcpServers": {
    "foliofen": {
      "command": "npx",
      "args": ["-y", "@lifan-builds/foliofen-cli", "mcp"]
    }
  }
}
```

Or if installed globally, use `"command": "foliofen-cli", "args": ["mcp"]`. Keeping bare `npx -y @lifan-builds/foliofen-cli mcp` (without `@latest`) stays offline-safe while background auto-updates refresh the cached install in place.

Tools exposed by `foliofen-cli mcp`:

| Tool | Purpose |
| --- | --- |
| `list_records` | List record metadata with optional `category`, `patient`, `sourceHost`, and `days`/date filters (read-only) |
| `search_records` | Search across titles, visit notes, lab components, and medications with matched excerpts (read-only) |
| `get_record` | Read full text, clinical metadata, quality flags, and attachment metadata by record `id` (read-only) |
| `get_lab_trends` | Compute longitudinal lab series, deltas, out-of-range flags, directional trends, and Markdown tables (read-only) |
| `list_medications` | List active or historical medications with dosing instructions and start dates (read-only) |
| `list_visits` | Summarize recent visit notes, clinicians, highlights, and documented follow-up items (read-only) |
| `get_visit_prep_brief` | Generate the complete longitudinal clinical brief (`md` or `json`) and structured visit-prep questions (read-only) |
| `report_issue` | Draft or submit a sanitized GitHub issue using two-step user confirmation (`confirmedByUser=false` first) with strict PHI/secret rejection |

All 7 clinical tools in `foliofen-cli mcp` are strictly read-only over your health data: they read only the configured local store (or built-in synthetic demo store when `--demo` is set), never mutate store files on disk, and never send clinical records over the network. `report_issue` operates strictly locally with zero cloud phone-home and never reads your local record store. (Optional background update checks fetch only public package version metadata and can be disabled with `DISABLE_AUTOUPDATER=1` or `FOLIOFEN_NO_UPDATE_CHECK=1`.) When you connect an external MCP host, that host's privacy and data-handling policy governs any records you query through it.

## Reporting issues (`foliofen-cli report-issue`)

Draft and submit sanitized GitHub issue reports from the CLI or MCP `report_issue` tool with zero cloud telemetry or phone-home:

```bash
# Step 1: Build a sanitized draft and pre-filled GitHub issue URL (default: unconfirmed)
foliofen-cli report-issue \
  --category bug \
  --title "get_lab_trends skips <= comparator in reference range" \
  --description "Reproducible with synthetic fixtures via foliofen-cli brief --demo." \
  --tool-name get_lab_trends \
  --json

# Step 2: After reviewing the exact draft with the user, submit via authenticated gh CLI
# (or open the pre-filled githubIssueUrl if gh is unavailable)
foliofen-cli report-issue \
  --category bug \
  --title "get_lab_trends skips <= comparator in reference range" \
  --description "Reproducible with synthetic fixtures via foliofen-cli brief --demo." \
  --tool-name get_lab_trends \
  --confirm \
  --json
```

Safety rules for `report-issue` and MCP `report_issue`:

- **Always confirm the draft with the user before submitting.** Call with `confirmedByUser: false` (or omit `--confirm`) first, review the exact title, description, diagnostics, and labels with the user, and only submit with `confirmedByUser: true` / `--confirm` after explicit approval.
- **Never include PHI, secrets, or PII.** A single boundary sanitizer fails fast and hard-rejects private keys, credentialed URIs, Bearer/Cookie headers, API keys/PATs/JWTs, emails, SSNs, 13–19 digit card/account numbers, phone numbers, raw home paths (`/Users/...`, `/home/...`, `C:\Users\...`), and strict clinical PHI patterns (MRNs, DOB + identifiers, clinical note excerpts, and patient portal IDs). Sensitive input is never silently stripped and submitted.
- **Zero cloud phone-home.** Submission either opens a pre-filled `github.com/lifan-builds/foliofen-cli/issues/new` URL or invokes your local authenticated `gh` CLI after confirmation.

## What stays local

- The project has no hosted backend, account service, telemetry, or cloud sync.
- Credentials come from your environment or a local `.env` only when `--login`
  is requested.
- The dedicated Chrome profile contains authenticated cookies and must be
  protected like a password.
- Records, downloaded attachments, exports, and state files are written with
  private permissions on POSIX systems.
- There is no built-in LLM or Ask AI feature. If you give an export to another
  program, that program's privacy policy and network behavior apply.

See [PRIVACY.md](PRIVACY.md) and [SECURITY.md](SECURITY.md) before using real
records.

## Beta limitations

- macOS with Google Chrome is the supported launch configuration.
- Epic changes portal markup and routes without notice. Compatibility varies.
- Headless mode may fail when MFA, CAPTCHA, or device verification is required.
- Embedded PDF text needs Python with `pypdf`. Image-only PDF OCR additionally
  needs the macOS Swift toolchain and Vision framework.
- Sync reads the chart available to the signed-in user. You are responsible for
  following the portal's terms and accessing only records you are authorized to
  view.

## Development

```bash
npm test
npm run check:legal
npm run check:release
```

The test suite uses synthetic fixtures. Release checks must never launch a live
portal, read an authenticated browser profile, or inspect a local record store.

### Releasing

Releases are published to npm from GitHub Actions using tokenless OIDC Trusted
Publishing ([`.github/workflows/release.yml`](.github/workflows/release.yml))
without stored npm tokens.

One-time npmjs.com setup (under package **Settings → Trusted Publisher** for
`@lifan-builds/foliofen-cli`, selecting **GitHub Actions**):

- **Organization or user:** `lifan-builds`
- **Repository:** `foliofen-cli`
- **Workflow filename:** `release.yml`
- **Environment name:** *(leave blank)*

To publish a release, bump `version` in `package.json`, update `CHANGELOG.md`,
merge to `main`, and push the matching `v<version>` tag:

```bash
git tag v0.1.7
git push origin v0.1.7
```

You can also run the workflow manually via `workflow_dispatch` with
`dry_run: true` (the default) to verify tests, `check:release`, and
`npm pack --dry-run` without publishing.

## Project structure

```text
src/cli.mjs           command-line entrypoint
src/browser/          dedicated Chrome and MyChart sync boundary
src/extraction/       MyChart DOM extraction
src/core/             filtering, export, paths, privacy helpers
src/storage/          atomic local JSON store
scripts/              harness and release helpers
tests/                synthetic regression tests
```

Bug reports and contributions are welcome, but never include
patient data, credentials, screenshots, authenticated URLs, or real exports.

## Upgrading from the previous name

The executable is now `foliofen-cli`. Existing private data directories,
`MYCHART_CLI_HOME`, and `AWESOME_MYCHART_*` configuration remain compatible.
The on-disk `mychart-cli` directory and `.awesome-mychart` legacy paths are
internal compatibility identifiers; do not rename or delete them during this
update. Existing exports remain readable.

## License

Open source under [AGPL-3.0-only](https://github.com/lifan-builds/foliofen-cli/blob/main/LICENSE), with the Section 7 attribution terms in [ATTRIBUTION.md](https://github.com/lifan-builds/foliofen-cli/blob/main/ATTRIBUTION.md) and summary in [NOTICE](https://github.com/lifan-builds/foliofen-cli/blob/main/NOTICE). Copies and modified versions must keep this credit in their README and `--version`, About, or MCP `serverInfo` output, mark their changes, and comply with AGPL-3.0 Section 13 (any modified or hosted version offered over a network, including a hosted web app or Remote MCP endpoint, must prominently offer all users the Complete Corresponding Source under `AGPL-3.0-only`):

> Based on Foliofen CLI by lifan-builds (https://github.com/lifan-builds/foliofen-cli)

**Trademarks:** `Foliofen`, `Foliofen CLI`, `foliofen-cli`, and `lifan-builds` are proprietary marks of lifan-builds (see [TRADEMARKS.md](https://github.com/lifan-builds/foliofen-cli/blob/main/TRADEMARKS.md)). No license in this repository grants trademark rights except as required to reproduce the attribution notice above.

Copyright © 2026 [lifan-builds](https://github.com/lifan-builds). Pull requests are welcome under [CONTRIBUTING.md](https://github.com/lifan-builds/foliofen-cli/blob/main/CONTRIBUTING.md) with a one-time [CLA](https://github.com/lifan-builds/foliofen-cli/blob/main/CLA.md). For licensing outside AGPL, open an issue.
