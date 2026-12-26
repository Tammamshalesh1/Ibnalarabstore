# Platform and deployment map

This repository is the source of truth for application code. Hosting dashboards are deployment targets, not independent code-authoring sources. Changes made directly in a hosting dashboard must be brought back into GitHub deliberately; they are not reverse-synchronized into source code.

## Repositories and projects

| Resource | Purpose | Deployment role |
|---|---|---|
| `Tammamshalesh1/Ibnalarabstore` | Main monorepo: store frontend, Telegram backend, and `yaahlan-android-agent/` | Primary source repository; default branch `main` |
| `Tammamshalesh1/ibnalarabstore-images` | Separate image/assets repository | Asset source only; not a deploy target unless a consumer explicitly references it |

## Production destinations

| Platform | Resource | Source / build | Policy |
|---|---|---|---|
| Render | `ibnalarabstore-telegram` (`srv-dc9k0jc9v7es739f4qfg`) | Same GitHub repo, `main`; repository root; `npm install` / `npm start` | Production Telegram backend. Native Render auto-deploy is enabled for commits to `main`. Keep secrets in Render only. |
| Vercel | `ibnalarabstore` (`prj_MTmF0SZ5dYGEBfOEXGtphjmvNpxp`) | Same repo; Vite app in `platform/`; install `cd platform && npm install`; build `cd platform && npm run build`; output `platform/dist`; Node `24.x` | Production frontend and branch previews. Only deployments marked `target=production` are production; branch previews are not production aliases. Preserve current SSO protection. |
| Firebase Hosting | Project `ibnalarabstore-d92cf`, store site `ibnalarabstore-d92cf` | `platform/firebase.json`; build output `platform/dist` | Store frontend hosting. Deploy explicitly from `platform/` using `npm run deploy:hosting`. |
| Firebase Hosting | Site `ibnalarabstore-agent-updates` | Existing APK and update manifest artifacts | Separate release channel for Android APK/update metadata. Never deploy the store frontend build to this site. |

## Branch and environment policy

- `main` is the only production source branch.
- Feature, fix, maintenance, and integration branches are development branches. They may create preview builds but must never be mapped to production domains.
- Pull-request previews are for verification only. Merge only after the relevant build and tests pass.
- `catalog-data` is a data-only branch for approved supplier catalog data. Vercel has generated preview deployments for it; the inspected deployments have `target=null` and are not production deployments. Do not promote these previews or merge catalog data as application code.
- `feature/yaahlan-phone-android-agent` is an isolated Android-agent development branch. Its APK release path remains separate from web hosting.
- Do not delete branches or Render preview/test services as part of routine synchronization. Inventory and confirm ownership, open-PR usage, and active workloads first.
- Do not run GitHub Actions as a deployment dependency. GitHub Actions quota is unavailable; use platform-native Git integrations where available and the explicit Firebase CLI command when needed.

## Vite and Firebase configuration

- Vite app root: `platform/`.
- Build command: `npm run build` from `platform/`.
- Build output: `platform/dist/`.
- Firebase config: `platform/firebase.json`.
- Firebase project alias: `platform/.firebaserc` points to `ibnalarabstore-d92cf`.
- Deploy store Hosting only: run `npm run deploy:hosting` from `platform/`.
- The deploy script builds first, then deploys only Hosting. It does not deploy Functions or Firestore rules.
- The Android update site is intentionally not included in this command.

## Synchronization model and safety gates

1. Edit source in a named GitHub branch.
2. Build and test the affected component in a preview environment.
3. Review the diff and merge into `main` only after successful checks.
4. Render and Vercel receive `main` through their existing native Git connections.
5. Firebase Hosting is deployed explicitly with the command above after the frontend build passes. No GitHub Actions workflow is required.
6. Keep platform secrets, Firebase service-account keys, supplier tokens, and API credentials out of Git. Configure them only in the owning platform's secret/environment settings.
7. Never mirror every branch into production. Never copy production secrets between platforms.
8. Changes made in Render/Vercel/Firebase consoles do not automatically rewrite GitHub source; reproduce approved configuration changes in code or deployment documentation.

## Verified inventory (2026-12-26)

### GitHub

- Repository is private, not archived, and has `main` as its default branch.
- Current inventory returned 221 branches and 19 open pull requests. Exactly 13 legacy alias branches were deleted on 2026-12-26 after explicit user approval and per-branch revalidation; no other branches were deleted.
- The open PRs include 11 branches with matching Render PR preview services: #190, #177, #167, #158, #141, #139, #132, #97, #94, #77, and #74.
- No additional branch cleanup is authorized by this inventory; preserve all remaining branches unless individually reviewed and approved.
- The repository ruleset endpoint returned HTTP 403 for this private repository, so branch-protection/ruleset configuration could not be independently verified through the available GitHub API. Do not claim that a required-review or status-check rule is active until verified in GitHub settings.

### Render

- Production service `srv-dc9k0jc9v7es739f4qfg` is connected to this repository and `main`, with `autoDeploy=yes`; the service was not suspended.
- The Render inventory returned 34 services: 11 PR previews, 22 named test/build/CI services, and one production service. The 11 PR previews correspond to currently open PRs listed above.
- Of the 22 test/build/CI services, 14 are suspended and 8 remain active. Recent event history confirms activity on Facebook stories, Render test-controller, emulator JDK, markup build-test, wallet transfer, and achievements Java. Retain all 22; do not suspend or delete them without separate workload/ownership confirmation.
- Production has no configured Render health-check path. Its latest deployment succeeded on main commit 9ae62a78ee2726249a92f0f06a87a60543645b7e (2026-12-26); deployment success is not an application-level health-check result.

### Vercel

- Project `ibnalarabstore` uses framework `vite`, Node `24.x`, and the `platform/` app.
- Latest verified production deployment: dpl_D871xrMuetU13Z4BfhoNot4iFRS3, state READY, sourced from main commit 9ae62a78ee2726249a92f0f06a87a60543645b7e.
- The latest catalog-data deployment was READY with target=null; it was a preview, not production. The Vercel project Ignored Build Step now skips only when VERCEL_GIT_COMMIT_REF=catalog-data and continues for every other branch. Production and ordinary PR previews remain enabled.
- Project SSO protection is enabled for deployment URLs except custom domains. Preserve this setting unless an explicit security review approves a change.

### Firebase

- Store Hosting project alias points to `ibnalarabstore-d92cf`.
- The explicit Hosting-only deploy completed successfully after authentication. Current checks returned HTTP 200 for the store Hosting URL, Vercel production URL, Render service root, and Android update manifest endpoint.
- The Android update site remains separate and was not part of this store Hosting deployment.
- No Functions deployment or Firestore rules deployment was performed.

## Remaining governance work

- Continue per-service review of the 22 Render test/build/CI services. Current state and recent activity were inspected; do not suspend or delete any without separate explicit approval.
- Remaining Git branches number 221 after the 13 approved legacy aliases were removed. Do not bulk-delete by naming pattern or matching commit prefix.
- Verify GitHub branch protection/rulesets in the GitHub web settings because the available API could not read them.
- Verify the Vercel Git integration's production-branch setting in the project dashboard if it is not exposed by the connected API; observed production deployments currently point to `main`.
