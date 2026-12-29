# Yaahlan local intelligence — validation matrix

Status convention: **NOT RUN** means no device/build result is claimed. Do not mark any item passed without attached logs or a reproducible observation.

## Automated unit tests (authored, not executed)

| Test | Coverage | Status |
|---|---|---|
| Arabic OCR text normalization | Arabic and Persian digits, Arabic diacritics, Latin identifiers | NOT RUN |
| Training record privacy | Reject password, connection token, phone, email, arbitrary user ID, free text | NOT RUN |
| Skill source identity | Exact screen signature and layout required | NOT RUN |
| Element identity | Expected label/description and class must match | NOT RUN |
| Skill independence | Two separate training recordings required | NOT RUN |
| Skill result | Exact result screen and layout required | NOT RUN |
| Unexpected action | Submit/transfer/purchase/confirm actions rejected as learned skills | NOT RUN |
| Safe fallback and timeout | Only bounded timeout and stop-without-extra-click fallback accepted | NOT RUN |
| Coordinate safety | Normalized bounds constrained to screen and disagreement removes coordinate replay | NOT RUN |

## Mandatory original app-signing gate (not executed)

| Scenario | Required result | Status |
|---|---|---|
| Local Debug APK with original keystore | APK is signed by alias `ibnalarabstore-yaahlan-production` and pinned official SHA-256 | NOT RUN |
| Release APK/AAB with original keystore | APK/AAB is signed by the same original certificate | NOT RUN |
| Missing keystore or password | Packaging task fails before producing APK/AAB | NOT RUN |
| Wrong alias or wrong certificate | Packaging task fails on alias/fingerprint mismatch | NOT RUN |
| Wrong key password / private key unavailable | Packaging task fails; no unsigned/debug-key fallback | NOT RUN |
| Final APK certificate inspection | `apksigner verify --print-certs` reports the pinned SHA-256 | NOT RUN |\n| Verified build helper script | `bash scripts/build-verified-signed.sh` completes tests/build and validates APK/AAB fingerprints | NOT RUN |

The pinned original certificate SHA-256 is `46:62:0E:F1:4E:37:86:FD:0C:94:4E:BA:D8:41:2D:7D:1F:45:EB:04:AB:4E:71:03:30:D4:BA:2E:9C:B4:DB:9E`. Never put the keystore, private key, or passwords in the repository or chat. All APK/AAB packaging tasks are blocked unless the original local signing material is available and verified.

## Required real-device validation

| Scenario | Safe procedure / expected result | Status |
|---|---|---|
| Arabic OCR on real Yaahlan screen | Observe only approved navigation labels; no raw OCR text is persisted | NOT RUN |
| Arabic/Latin digits and IDs | Compare rendered identifiers and quantities without recording actual customer values | NOT RUN |
| Different screen sizes and densities | Re-check element class, label and normalized bounds; reject stale coordinates | NOT RUN |
| Renamed or moved buttons | Exact label/layout mismatch rejects the learned skill | NOT RUN |
| Unexpected ad or popup | Stop; do not click through an unknown dialog | NOT RUN |
| Skill restore after app restart | Restore encrypted learning backup, reopen app and verify metadata/counters remain intact | NOT RUN |
| Changed source screen | Skill is rejected before click | NOT RUN |
| App interruption during video recording/analysis | Partial file is not registered as a complete recording; analysis lock is released | NOT RUN |
| Storage full during video write | Stop with explicit error; no partial file is treated as a valid training video | NOT RUN |
| Financial action isolation | A learned skill cannot invoke transfer, purchase, confirmation, amount entry, or queue claim; only the existing coordinator can execute the order | NOT RUN |

## Release gate

- Run Gradle unit tests, Android lint, and approved signed APK/AAB builds through CircleCI only; do not use GitHub Actions, EAS/Appcircle, Vercel, or Replit.
- Test the installed APK on the authorized Redmi Note 8 device.
- Attach test output and device observations before marking any scenario PASS.
- No real transfer or customer charge is permitted during these tests. Use safe navigation-only cases and test doubles where financial workflow coverage is needed.
- Keep production merge blocked until all required scenarios pass.


## CircleCI pipeline activation and signed build

- [ ] `.circleci/config.yml` added at repository root; CircleCI project connection still requires activation in the CircleCI dashboard.
- [ ] Unit tests and lint pipeline run on the PR without production signing secrets.
- [ ] Create restricted CircleCI Context `yaahlan-production-signing` and add `YAAHLAN_CI_KEYSTORE_BASE64`, `YAAHLAN_CI_STORE_PASSWORD`, and `YAAHLAN_CI_KEY_PASSWORD`.
- [ ] Protect `main`; restrict the signing Context to the owner/authorized maintainers and only `main` plus the approved candidate branch.
- [ ] Approve the protected-main signing gate, run signed APK/AAB build, and verify the official SHA-256 certificate on every artifact.
- [ ] Configure a private, owner-only APK delivery channel (do not publish signed APK/AAB as artifacts while the repository/project is public), then install the signed APK on Redmi Note 8 and verify update/signature continuity and local learning data preservation.
- [ ] No real purchase or top-up during CI or device validation.

**Current status:** CircleCI configuration and signing adapter are committed to the candidate branch; no CircleCI project has been connected and no pipeline/build has run yet. All runtime results remain NOT RUN until supported by CircleCI evidence.
