# Live harness

Dedicated Chrome/Puppeteer profile (`foliofen-cli browser --help`); never reuse the user's Chrome profile.

- **macOS:** headless uses TCP CDP (Chrome closes pipe on startup); visible uses pipe.
- Confirm visible Chrome PID/window before asking user to log in; reuse prepared MyChart tab.
- Headless only without MFA/CAPTCHA (`foliofen-cli browser ensure --headless --validate --wait`).
- If `check:live`/`validate:live` fail to reach local CDP in sandbox, rerun with local-CDP approval.
