# Dedicated Phone Bridge Relay

Deploy this directory as a separate Node web service (never as part of the store backend). It accepts one authenticated device WebSocket and exposes the restricted MCP endpoint. The temporary REST command route is for development only and must be closed behind a relay-internal authenticated boundary before real use.

Required device environment values:
- `YAH_PHONE_DEVICE_ID`: UUID assigned to the paired laptop.
- `YAH_PHONE_DEVICE_TOKEN`: random device-only secret, 32+ characters.
- `PORT`: supplied by the hosting platform.
- `MCP_ALLOWED_HOSTS`: exact public hostname(s), comma-separated, for the MCP endpoint.

Google-backed authorization values to configure only after the OAuth implementation is added:
- `GOOGLE_CLIENT_ID`: Google OAuth Web client ID.
- `GOOGLE_CLIENT_SECRET`: Google OAuth Web client secret.
- `GOOGLE_ALLOWED_SUB`: exact immutable Google account subject (`sub`) permitted to own this bridge. Do not substitute an email address or allow first-user enrollment.

Never commit secrets or real values to Git. Google login must request only `openid email profile`; no Google API access is needed for phone control.

The device connects to `wss://HOST/v1/device/connect` with `Authorization: Bearer DEVICE_TOKEN` and `X-Yaahlan-Device-Id`. Only the device credential is accepted on this connection.

Only the explicit operations implemented in the local bridge are accepted. The relay has bounded pending requests, a short timeout, a low command rate, one active device connection, and no generic proxy or shell route.

## Hosting caveats

This initial relay uses in-memory session state and supports a single service instance. A free host may sleep, restart, or drop long-lived WebSockets. It is suitable for a controlled connectivity trial, not yet a guaranteed always-on control plane. Do not scale to multiple instances or treat this as production-ready until durable session handling, reconnect tests, audit retention, origin/plugin authentication review, and abuse limits are completed.

## MCP Streamable HTTP endpoint

The relay exposes a remote MCP endpoint at `POST /mcp`, implemented with the official TypeScript MCP SDK (Streamable HTTP). The six MCP tools are deliberately limited to phone status, screenshot capture, UI inspection, tapping a fresh clickable node, scrolling a fresh scrollable node, and Android Back. The MCP handlers call the same strict relay command dispatcher as the REST endpoint; they do not add shell, computer, or filesystem capabilities.

Set `MCP_ALLOWED_HOSTS` to a comma-separated list of exact public hostnames for this relay (hostnames only, no scheme or path). The MCP route rejects requests whose Host header is not on this list.

## Authentication architecture (decision: Google)

Google is the sole upstream identity provider. The intended flow is Google OpenID Connect Authorization Code login, validated server-side with Google's maintained Node.js auth library. The relay must identify the owner by Google's immutable `sub` claim and compare it with the configured `GOOGLE_ALLOWED_SUB` value. Email-only matching and automatic first-user enrollment are prohibited.

Google ID tokens and Google API access tokens are not MCP bearer tokens. The relay must act as its own OAuth authorization server for this MCP resource: after Google login and explicit user consent, issue relay-owned access tokens with the exact MCP resource as audience, narrow phone-tool scopes, short expiry, and refresh-token rotation/revocation. Implement Authorization Code + PKCE S256, exact redirect URI validation, state and nonce checks, OAuth authorization-server metadata, RFC 9728 protected-resource metadata, and `offline_access` refresh capability. Use a maintained OAuth authorization-server library rather than hand-rolling token cryptography or protocol parsing.

The current static plugin bearer token remains temporary development authentication. The Google OIDC and OAuth authorization-server flow are NOT implemented yet. Do not connect ChatGPT or expose this service for real use until the OAuth flow, owner lock, relay-internal command boundary, and tests are complete.

## Local checks

For local development, copy `.env.example` to `.env`, run `npm install`, then `npm run check` and `npm test`. The relay loads `.env` with dotenv; the hosting platform's injected environment values take precedence. These checks do not replace end-to-end testing against the actual Windows computer and phone.
