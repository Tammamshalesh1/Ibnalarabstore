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
| Render | `ibnalarabstore-telegram` (`srv-dc9k0jc9v7es739f4qfg`) | Same GitHub repo, `main`; root directory; `npm install` / `npm start` | Production Telegram backend. Render auto-deploy is enabled. Keep secrets in Render only. |
| Vercel | `ibnalarabstore` (`prj_MTmF0SZ5dYGEBfOEXGtphjmvNpxp`) | Same repo; Vite app in `platform/`; `cd platform && npm install`; `cd platform && npm run build`; output `platform/dist` | Production frontend and branch previews. The Vite production deployment must pass build before alias promotion. |
| Firebase Hosting | Project `ibnalarabstore-d92cf`, default site `ibnalarabstore-d92cf` | `platform/firebase.json`; build output `platform/dist` | Store frontend hosting. Deploy explicitly from `platform/` using `npm run deploy:hosting`; requires an authenticated Firebase CLI session. |
| Firebase Hosting | Site `ibnalarabstore-agent-updates` | Existing APK and update manifest artifacts | Separate release channel for Android APK/update metadata. Never deploy the store frontend build to this site. |

## Branch and environment policy

- `main` is the only production source branch.
- Feature, fix, maintenance, and integration branches are development branches. They may create preview builds but must never be mapped to production domains.
- Pull-request previews are for verification only. Merge only after the relevant build and tests pass.
- `catalog-data` is a protected data-only branch for the approved supplier catalog. Do not merge it into application code or deploy it as a code branch.
- `feature/yaahlan-phone-android-agent` is an isolated Android-agent development branch. Its APK release path remains separate from web hosting.
- Do not delete branches or Render preview services as part of routine synchronization. Inventory and confirm ownership and open-PR usage first.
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

## Verified baseline (2026-12-26)

- Render production service is connected to this repository and `main`, with auto-deploy enabled.
- Vercel project framework is Vite; its production deployment for commit `f7726c84c4f0c46eb939b0e8e2f40834d34b4fed` completed with state `READY`.
- Vercel build uses the `platform/` Vite app.
- Firebase Hosting configuration exists at `platform/firebase.json`, but this repository previously lacked a `.firebaserc` alias and an explicit Hosting deploy script. This branch adds both.
- Firebase deployment itself still requires an authenticated Firebase CLI session and must be verified after running the deploy command.
- The Render workspace contains numerous historical test and PR-preview services. They are intentionally retained pending a separate usage/ownership audit.
