# Security

Sketchyard builds firmware and flashes devices on your network, so security reports matter.

**Please do not open a public issue for security problems.** Report them privately via
[GitHub: Report a vulnerability](https://github.com/SkaFUU/sketchyard/security/advisories/new).
You will get an answer within a few days.

Supported: the latest release. Fixes are released as a new version of the Home Assistant app.

Scope examples: secrets leaking into logs, build output or backups; flashing a device without the
required confirmation; the app's HTTP API reachable without Home Assistant authentication; OTA
without the configured password.
