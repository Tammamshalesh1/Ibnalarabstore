# Security model and release gate

## Trust boundaries
1. Android phone ↔ USB ADB: the local bridge accepts USB transport only and requires an authorized device.
2. Windows laptop ↔ relay: the laptop initiates WSS/TLS outbound. No inbound listener or ADB-over-network listener is configured.
3. ChatGPT tool ↔ relay: a distinct bearer secret authorizes only the allowlisted phone operation endpoint.

## Explicitly prohibited
- Arbitrary shell commands, arbitrary ADB arguments, terminal access, filesystem browsing, file upload/download, package installation, contact/SMS access, and store production credentials.
- Putting device or plugin secrets in Git, source code, logs, screenshots, or support messages.
- Sharing the relay with the production store backend or reusing its authentication tokens.

## Required before real use
- Generate independent high-entropy device and plugin secrets; store them only in the relay host's secret manager and the local Windows environment.
- Add TLS-only deployment, strict request origin policy where applicable, secret rotation/revocation, durable audit records without sensitive screen contents, and explicit pairing confirmation.
- Restrict relay ingress to authenticated plugin clients. Do not expose health details beyond minimal liveness.
- Add request replay protection, per-user authorization, and image response size enforcement at the MCP adapter.
- Conduct threat-model review and automated tests for malformed messages, oversized payloads, replay, stale node IDs, disconnect races, stop-file behavior, and multiple ADB devices.
- Verify Android accessibility permissions and user consent before enabling any interaction.
- Run dependency audit and pin/lock dependencies before deployment.

The current code is a development foundation, not a security-certified or production-ready remote-control service.
