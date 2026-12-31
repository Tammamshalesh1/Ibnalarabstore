# Dedicated Yaahlan Phone Bridge Relay

This is a separate Node.js service. It is not part of the production store backend or the existing order-fulfilment service. It accepts one authenticated USB-phone bridge WebSocket and exposes a single OAuth-protected MCP endpoint.

## Implemented authentication architecture

- Google is the only upstream identity provider, through Better Auth's Google OpenID Connect Authorization Code flow.
- Only the exact Google email in `GOOGLE_ALLOWED_EMAIL` is admitted, and only when Google's verified profile marks `email_verified` as true. Email/password login is disabled.
- Better Auth's `@better-auth/mcp` plugin is the OAuth 2.1 authorization server. It provides authorization-code + PKCE, token issuance and refresh, authorization-server discovery, and RFC 9728 protected-resource metadata.
- `@better-auth/cimd` supplies MCP Client ID Metadata Document discovery. Dynamic Client Registration is not enabled.
- MCP access tokens are audience-bound to the exact `MCP_RESOURCE_URL`, expire after 10 minutes, and require the `phone:control` scope. Refresh-token reuse is disabled.
- Better Auth sessions, OAuth clients, consent, authorization codes, access tokens, refresh tokens, and related records are stored in a dedicated Firestore project through the `better-auth-firestore` adapter.
- The OAuth token subject is Better Auth's internal user record ID, which is created only after the allowlisted Google `sub` passes the identity gate. Do not assume the MCP token's `sub` claim is the raw Google subject.

Google ID tokens and Google API access tokens are never accepted as MCP bearer tokens. The Google login requests only `openid email profile`; it does not request access to Gmail, Drive, or other Google APIs. Google account linking is disabled, OAuth tokens are encrypted at rest, and account tokens are not refreshed or used after sign-in.

## Required environment

Set these values only in the dedicated relay host's secret manager. Never commit them.

| Variable | Purpose |
| --- | --- |
| `YAH_PHONE_DEVICE_ID` | UUID assigned to the paired Windows computer |
| `YAH_PHONE_DEVICE_TOKEN` | Device-only random secret, at least 32 characters |
| `PORT` | Supplied by the hosting platform |
| `MCP_ALLOWED_HOSTS` | Exact public relay hostname(s), comma-separated |
| `BETTER_AUTH_URL` | Canonical HTTPS origin of this relay |
| `MCP_RESOURCE_URL` | Exact MCP resource URL: `https://HOST/mcp` |
| `BETTER_AUTH_SECRET` | Random Better Auth signing secret, at least 32 characters |
| `GOOGLE_CLIENT_ID` | Google OAuth Web client ID |
| `GOOGLE_CLIENT_SECRET` | Google OAuth Web client secret |
| `GOOGLE_ALLOWED_EMAIL` | Exact verified Google email allowed to sign in |
| `YAH_PHONE_FIREBASE_PROJECT_ID` | ID of the new, separate bridge Firebase project |
| `YAH_PHONE_FIREBASE_CLIENT_EMAIL` | Service-account email from that separate project |
| `YAH_PHONE_FIREBASE_PRIVATE_KEY` | Service-account private key; preserve escaped newlines |

The application explicitly refuses to use the production store Firebase project `ibnalarabstore-d92cf`. The deployed dedicated project is `yaahlan-phone-bridge`; the service-account project suffix matches it. A live read-only check confirmed that the existing Firestore database is the separately named database ID `default` and that `(default)` does not exist in this project. The relay therefore uses `getFirestore(app, "default")`, and the `firebase.json` in this directory targets the same database. Apply the included `firestore.rules` to this database using: `firebase deploy --config firebase.json --only firestore:rules --project "$YAH_PHONE_FIREBASE_PROJECT_ID"`. The repository-root `firebase.json` only configures the store's local emulator ports and does not deploy these bridge rules. A read-only `firestore_preflight` check runs at relay startup without creating documents or reading document contents. **Compatibility risk:** Firebase currently labels the Admin SDK named-database overload as Public Preview; do not switch to `(default)` without creating that database and performing a controlled migration of Better Auth users, sessions, OAuth clients, consents, and tokens.

Google OAuth's authorized redirect URI must be:
`https://HOST/api/auth/callback/google`

Both `GOOGLE_ALLOWED_EMAIL` and the immutable Google `sub` in `GOOGLE_ALLOWED_SUB` are required. The runtime rejects an identity unless the provider is Google, the subject matches exactly, the email matches exactly (case-insensitive), and Google marks the email verified.

Do not reuse the store's Firebase service account, phone-agent token, or any production credential.

## Phone connection and MCP tools

The device connects to `wss://HOST/v1/device/connect` with `Authorization: Bearer DEVICE_TOKEN` and `X-Yaahlan-Device-Id`. Only the device credential is accepted on this connection.

The only public command interface is `POST /mcp`. It is protected by Better Auth's OAuth token verifier, exact resource audience validation, the `phone:control` scope, and the exact Host allowlist. The old `/v1/device/commands` REST route and static plugin bearer token have been removed.

The six MCP tools are:
- `phone_status`
- `capture_phone_screen`
- `inspect_phone_ui`
- `tap_phone_ui_node`
- `scroll_phone_ui_node`
- `phone_back`

There is no generic shell, arbitrary ADB, filesystem, package-installation, contact/SMS, or general computer-access tool. Each phone command is still validated by the relay policy and the local bridge. Relay logs record only request ID, allowlisted operation, outcome, timestamp, and duration; they never include command arguments, screenshots, or UI contents.

The sign-in and consent pages carry the signed OAuth query through the flow. The consent page verifies that signature on the server before displaying the requested client, redirect destination, and scopes. No permission is granted without an explicit approval.

## Operational limitations and release gate

The relay currently keeps the active device WebSocket and pending commands in process memory and supports one service instance. A free host may sleep, restart, or drop long-lived WebSockets; this is not an always-on guarantee. Do not scale to multiple instances until device-session coordination and reconnect behavior are designed and tested.

The implementation is committed but has not yet been installed, run through its automated tests, connected to a real separate Firestore project, or exercised end-to-end with Google and the Windows phone bridge. Do not deploy or connect ChatGPT until those checks pass. No production service is changed by this branch.

## Local checks

From this directory:

```powershell
npm install
npm run check
npm test
```

The checks do not replace a Google OAuth round-trip, Firestore emulator/isolated-project test, MCP authorization test, or real Windows/Android device test.
