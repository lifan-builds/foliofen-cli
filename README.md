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
```

After npm downloads the package, the demo is deterministic and synthetic. It does not start Chrome, access the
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

Interactive terminal commands check for new releases at most once every 12 hours (cached in `~/.cache/foliofen-cli/update-check.json`, snoozed for 24 hours per version). Set `FOLIOFEN_NO_UPDATE_CHECK=1` or `NO_UPDATE_NOTIFIER=1` to disable automatic update checks.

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
git tag v0.1.3
git push origin v0.1.3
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

Open source under [AGPL-3.0-only](https://github.com/lifan-builds/foliofen-cli/blob/main/LICENSE), with the Section 7 attribution terms in [ATTRIBUTION.md](https://github.com/lifan-builds/foliofen-cli/blob/main/ATTRIBUTION.md). Copies and modified versions must keep this credit in their README and `--version` or About output, mark their changes, and may not use the Foliofen CLI name:

> Based on Foliofen CLI by lifan-builds (https://github.com/lifan-builds/foliofen-cli)

Copyright © 2026 [lifan-builds](https://github.com/lifan-builds). Pull requests are welcome under [CONTRIBUTING.md](https://github.com/lifan-builds/foliofen-cli/blob/main/CONTRIBUTING.md) with a one-time [CLA](https://github.com/lifan-builds/foliofen-cli/blob/main/CLA.md). For licensing outside AGPL, open an issue.
