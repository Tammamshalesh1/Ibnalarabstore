# Security model and release gate

## Trust boundaries
1. Android phone ↔ USB ADB: the local bridge accepts USB transport only and requires an authorized device.
2. Windows laptop ↔ relay: the laptop initiates WSS/TLS outbound. No inbound listener or ADB-over-network listener is configured.
3. ChatGPT tool ↔ relay: the MCP endpoint must use OAuth 2.1 access tokens issued for this relay. The current static bearer gate is temporary development authentication only.

## Google identity decision

Google is the sole upstream identity provider for the owner login. Use Google's OpenID Connect Authorization Code flow with only the `openid`, `email`, and `profile` scopes. Validate the returned ID token server-side with Google's maintained `google-auth-library`, checking signature, issuer, audience, expiry, and the request nonce. Use Google's immutable `sub` claim as the owner identity; email is display/contact metadata and must not be the durable account key.

The Google ID token and Google API access token are identity-provider credentials. They are NOT MCP access tokens and must never be accepted as bearer credentials by `/mcp` or `/v1/device/commands`.

The relay remains the OAuth authorization server for its own MCP resource. After successful Google login and explicit approval, it must issue its own short-lived access token whose audience is the exact MCP resource URL, whose scopes are limited to the six phone tools, and whose subject is the allowlisted Google `sub`. Implement authorization-code + PKCE (S256), exact redirect URI matching, state/nonce validation, authorization-server metadata, RFC 9728 protected-resource metadata, token expiry, refresh-token rotation/revocation, and the refresh capability required for `offline_access`. Use a maintained OAuth authorization-server library; do not implement cryptographic token signing or OAuth protocol parsing by hand.

Owner enrollment must be closed by default. Configure the expected immutable Google subject as a deployment secret (`GOOGLE_ALLOWED_SUB`) before enabling the authorization flow. Do not let the first person to visit the login page claim ownership, and do not rely on email-only matching. The Google OAuth client ID/secret and allowed subject belong only in the relay host's secret manager, never in Git.

## Explicitly prohibited
- Arbitrary shell commands, arbitrary ADB arguments, terminal access, filesystem browsing, file upload/download, package installation, contact/SMS access, and store production credentials.
- Putting device, Google OAuth, or MCP secrets in Git, source code, logs, screenshots, or support messages.
- Sharing the relay with the production store backend or reusing its authentication tokens.
- Accepting Google ID tokens or Google API access tokens as MCP bearer tokens.
- Automatically enrolling the first Google account or granting access based only on an email address.

## Required before real use
- Generate independent high-entropy device credentials and configure Google OAuth client credentials plus the exact owner Google subject in the relay host's secret manager.
- Add TLS-only deployment, strict request origin policy where applicable, secret rotation/revocation, durable audit records without sensitive screen contents, and explicit pairing confirmation.
- Replace the temporary static plugin bearer gate with the Google-backed OAuth authorization-server flow described above. Implement PKCE, protected-resource metadata, authorization-server discovery, audience-bound short-lived scoped tokens, refresh-token rotation/revocation, and owner-subject authorization. Do not put bearer credentials in a plugin manifest or `mcp.json`.
- Restrict the device command route so only the authenticated MCP server path can dispatch commands; use a distinct relay-internal credential or an equivalent private authenticated boundary, separate from both device credentials and end-user access tokens.
- Restrict relay ingress to authenticated plugin clients. Do not expose health details beyond minimal liveness.
- Extend operation-aware validation to every UI result field, and add audit logging without screen contents. The relay now validates PNG signature and size, UI snapshot structure, and result correlation. Replay/expiry enforcement through OAuth tokens and per-user authorization remain pending.
- Conduct threat-model review and automated tests for malformed messages, oversized payloads, replay, stale node IDs, disconnect races, stop-file behavior, multiple ADB devices, OAuth state/nonce/PKCE failures, token audience/scope confusion, refresh-token reuse, and owner-subject mismatch.
- Verify Android accessibility permissions and user consent before enabling any interaction.
- Run dependency audit and pin/lock dependencies before deployment.

The MCP Streamable HTTP transport and six restricted tools are implemented. Google OIDC and the relay's OAuth authorization server are NOT implemented yet; the static bearer gate remains in place for development only. The code remains a development foundation, not a security-certified or production-ready remote-control service.
