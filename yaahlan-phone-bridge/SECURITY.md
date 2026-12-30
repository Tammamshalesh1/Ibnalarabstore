# Security model and release gate

## Trust boundaries
1. Android phone ↔ USB ADB: the local bridge accepts USB transport only and requires an authorized device.
2. Windows laptop ↔ relay: the laptop initiates WSS/TLS outbound. No inbound listener or ADB-over-network listener is configured.
3. ChatGPT tool ↔ relay: a separate bearer token currently gates the allowlisted endpoint for controlled development tests. It is not yet the final OAuth authorization flow required for a remote ChatGPT plugin.

## Explicitly prohibited
- Arbitrary shell commands, arbitrary ADB arguments, terminal access, filesystem browsing, file upload/download, package installation, contact/SMS access, and store production credentials.
- Putting device or plugin secrets in Git, source code, logs, screenshots, or support messages.
- Sharing the relay with the production store backend or reusing its authentication tokens.

## Required before real use
- Generate independent high-entropy device and plugin secrets; store them only in the relay host's secret manager and the local Windows environment.
- Add TLS-only deployment, strict request origin policy where applicable, secret rotation/revocation, durable audit records without sensitive screen contents, and explicit pairing confirmation.
- Replace the temporary static plugin bearer gate with a verified OAuth 2.1 / OIDC authorization integration: authorization-server discovery, PKCE-compatible authorization code flow, RFC 9728 protected-resource metadata, short-lived scoped tokens, and an allowlist for the owner's authenticated subject. Do not put a bearer token in a plugin manifest or `mcp.json`.
- Restrict relay ingress to authenticated plugin clients. Do not expose health details beyond minimal liveness.
- Extend operation-aware validation to every UI result field, and add audit logging without screen contents. The relay now validates PNG signature and size, UI snapshot structure, and result correlation. Replay/expiry enforcement through OAuth tokens and per-user authorization remain pending. The current single plugin token is only a temporary one-owner development gate.
- Conduct threat-model review and automated tests for malformed messages, oversized payloads, replay, stale node IDs, disconnect races, stop-file behavior, and multiple ADB devices.
- Verify Android accessibility permissions and user consent before enabling any interaction.
- Run dependency audit and pin/lock dependencies before deployment.

The MCP Streamable HTTP transport and six restricted tools are implemented, but the current bearer gate is not yet a ChatGPT-compatible OAuth integration. The code remains a development foundation, not a security-certified or production-ready remote-control service.
