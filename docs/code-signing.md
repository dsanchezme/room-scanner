# Code signing

The Windows engine setup (`RoomScannerEngineSetup.exe`) is to be signed through the [SignPath Foundation](https://signpath.org), which gives free certificates to open-source projects. Until the application is approved, releases are unsigned and Windows shows "Unknown publisher".

## What is signed

- Only `RoomScannerEngineSetup.exe`, built by the `Engine setup` workflow (`.github/workflows/engine-setup.yml`) on GitHub Actions from the `main` branch of this repository.
- Nothing built on a personal computer, and no third-party binary. Node.js (`node.exe`) is already signed by the OpenJS Foundation; COLMAP and OpenMVS are downloaded during setup from their own releases and verified by SHA-256.

## Roles

| Role                     | Who                                         |
| ------------------------ | ------------------------------------------- |
| Committers and reviewers | [dsanchezme](https://github.com/dsanchezme) |
| Approvers                | [dsanchezme](https://github.com/dsanchezme) |

Every account with one of these roles uses multi-factor authentication on GitHub and SignPath.

## Process

1. A change reaches `main` through a pull request whose checks pass (lint, tests, build, gitleaks).
2. Raising `version` in `package.json` makes the workflow build a new setup and publish the `engine-v<version>` release.
3. Once SignPath is set up, the workflow sends the unsigned setup to SignPath as a signing request; an approver checks that it comes from the expected commit and approves it by hand. Only the signed file is published.

## Requirements this project meets

- GPL-3.0 license, no proprietary components; the source of everything signed is in this repository.
- The setup shows what it does and the privacy policy before installing, asks before any change, installs per user without administrator rights, and has an uninstaller (Settings › Apps).
- Product name, version and copyright are set in the setup's file properties.
- See [security.md](security.md) for how the app and engine avoid anything that looks like malware.
