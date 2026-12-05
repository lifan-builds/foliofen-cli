# Live harness

`foliofen-cli` uses a dedicated Chrome/Puppeteer profile for authenticated MyChart sessions and never reuses the user's normal Chrome profile. Discover exact flags, default paths, CDP port, and `AWESOME_MYCHART_URL` via `foliofen-cli browser --help`.

## Transport quirk (macOS)

Headless startup (`browser start --headless`) uses the TCP CDP endpoint because recent macOS Chrome builds can close the remote-debugging pipe during startup. Visible sessions keep pipe transport for input reliability.

## Agent rules

- Confirm the visible harness Chrome PID/window exists before asking the user to log in.
- Reuse the prepared MyChart tab; never switch to the user's personal Chrome profile.
- Use headless mode only when no MFA/CAPTCHA/device verification is expected; prefer `foliofen-cli browser ensure --headless --validate --wait` for unattended startup.
- Treat browser profiles, cookies, record stores, and exports like passwords and keep them local.
- If `check:live` or `validate:live` cannot reach local CDP inside a sandbox, rerun with local-CDP approval.
