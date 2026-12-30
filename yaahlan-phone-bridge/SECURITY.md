# Security model and release gate

## Trust boundaries

1. Android phone ↔ USB ADB: the local bridge accepts USB transport only and requires an authorized device.
2. Windows laptop ↔ relay: the laptop initiates WSS/TLS outbound. No inbound router port or ADB-over-network listener is configured.
3. MCP client ↔ relay: `POST /mcp` requires a Better Auth-issued OAuth access token with the exact MCP resource audience and `phone:control` scope.
4. Relay ↔ auth database: Better Auth stores users, sessions, OAuth clients, consent, authorization codes, tokens, and security records in a separate Firestore project through the Firestore adapter.

## Google owner identity

Google is the only upstream identity provider. Better Auth performs the Google OpenID Connect Authorization Code flow and validates the provider response. The application requests only `openid`, `email`, and `profile`; no Google API access is needed. Better Auth encrypts provider tokens at rest, disables account linking, and does not refresh provider tokens after sign-in because the bridge never calls Google APIs.

Before a user is created, linked, or signed in, Better Auth's `validateUserInfo` gate requires `source.oauth.providerId === "google"` and exact equality between the verified profile `sub` and the deployment secret `GOOGLE_ALLOWED_SUB`. Treat the Google subject as an opaque immutable string; never replace it with an email address. Email/password login is disabled and no other social provider is configured.

Better Auth creates its own local user record after the Google identity gate. The OAuth access token's `sub` is that local Better Auth user ID, not necessarily the raw Google `sub`. The local user can only be provisioned through the allowlisted Google identity in this service.

Google ID tokens and Google API access tokens are identity-provider credentials. They are NOT MCP bearer tokens and are never accepted by `/mcp`.

## MCP authorization

The relay uses the maintained Better Auth MCP OAuth provider, not hand-written OAuth or token cryptography:
- `@better-auth/mcp` owns OAuth 2.1 authorization-code + PKCE, token issuance/refresh, authorization-server metadata, and RFC 9728 protected-resource metadata.
- `@better-auth/cimd` supports MCP Client ID Metadata Documents. Dynamic Client Registration is not enabled.
- The official MCP TypeScript SDK v2 serves the stateless MCP 2026-07-28 request profile; legacy session-oriented protocol requests are rejected.
- The canonical resource is `MCP_RESOURCE_URL`, exactly `https://HOST/mcp`. The MCP verifier checks signature, issuer, audience, expiry, and the required `phone:control` scope.
- Access tokens expire after 10 minutes. Refresh-token reuse is disabled (`refreshTokenReuseInterval: 0`).
- The consent page verifies Better Auth's signed OAuth query before displaying the client ID, redirect destination, and requested scopes. The user must explicitly accept or deny.
- The exact relay Host allowlist is enforced separately from OAuth authentication.

The only public command interface is `POST /mcp`. The previous `/v1/device/commands` REST route and static plugin bearer token have been removed. The device WebSocket continues to require its own device-only secret. No MCP token or Google credential is accepted on the device connection. Relay audit events record only the request ID, allowlisted operation, outcome, timestamp, and duration; command arguments, screenshots, and UI contents are not logged.

## Firestore isolation

Use a new Firebase project dedicated to this bridge. The application refuses the known production store project ID `ibnalarabstore-d92cf`. Use a service account created in the dedicated project, store its credentials only in the relay host's secret manager, and deny direct client access through Firestore Security Rules. Never reuse the store service account or credentials.

The Firestore adapter is a third-party MIT-licensed project, not a Firebase- or Better Auth-maintained adapter. It must be included in dependency review and tested against the pinned Better Auth version and the Firestore Emulator before deployment. The relay pins adapter v1.3.2 for Better Auth 1.7; do not use the known-problematic 1.3.0 release. The dedicated Firestore database must be new and empty, so no legacy account-issuer backfill should be needed.

## Explicitly prohibited

- Arbitrary shell commands, arbitrary ADB arguments, terminal access, filesystem browsing, file upload/download, package installation, contact/SMS access, or general computer control.
- Putting device, Google OAuth, Better Auth, Firebase service-account, or MCP secrets in Git, source code, logs, screenshots, or support messages.
- Sharing the relay with the production store backend or reusing its authentication tokens.
- Accepting Google ID tokens or Google API access tokens as MCP bearer tokens.
- Automatically enrolling the first Google account or granting access based only on an email address.
- Exposing a direct REST command endpoint or a generic proxy to the public internet.

## Required before real use

- Create a separate Firebase project and Firestore database for the bridge; configure a dedicated service account with least privilege.
- Configure Google OAuth Web credentials and exact redirect URI `https://HOST/api/auth/callback/google`; configure `GOOGLE_ALLOWED_SUB` from the owner's verified Google account subject.
- Set independent device credentials, `BETTER_AUTH_SECRET`, canonical `BETTER_AUTH_URL`, `MCP_RESOURCE_URL`, and `MCP_ALLOWED_HOSTS` in the relay secret manager.
- Run dependency audit and review the third-party Firestore adapter source and release notes.
- Run unit tests, Firestore Emulator tests, Google OAuth state/nonce/PKCE tests, token audience/scope/expiry tests, refresh-token replay tests, consent tampering tests, and owner-subject mismatch tests.
- Verify metadata/discovery and MCP client compatibility, including the exact ChatGPT OAuth callback and CIMD behavior, before connecting the client.
- Verify log retention and access controls for the metadata-only command audit events; complete credential rotation/revocation procedures, explicit device pairing confirmation, and real-device reconnect tests.
- Verify Android accessibility permissions and user consent before enabling interaction.

This branch now contains the Better Auth/Google/Firestore integration and removes the static public command token. It remains unverified and is not production-ready until the release gates above pass.
