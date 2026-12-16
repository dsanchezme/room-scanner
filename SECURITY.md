# Security policy

Room Scanner is meant to be safe to install on a managed work computer. [docs/security.md](docs/security.md) describes how the app and the PC engine protect personal data and keys, and why nothing they do should look like malware.

## Supported versions

Only the latest release of the PC engine and the live web app (https://room-scanner.pages.dev) receive fixes.

## Reporting a vulnerability

Please report security problems privately, not in a public issue: use **Report a vulnerability** on the repository's [Security tab](https://github.com/dsanchezme/room-scanner/security/advisories/new). Include what you found, how to reproduce it and what an attacker could do with it.

You can expect a first answer within a week. Once a fix is released, the advisory is published with credit to the reporter, unless they prefer otherwise.

## Verifying a download

Download the engine setup only from this repository's [releases](https://github.com/dsanchezme/room-scanner/releases). Each release is built by GitHub Actions from the tagged source and lists the setup's SHA-256 sum; compare it with `Get-FileHash RoomScannerEngineSetup.exe` before running it.
