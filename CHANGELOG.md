# Changelog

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
