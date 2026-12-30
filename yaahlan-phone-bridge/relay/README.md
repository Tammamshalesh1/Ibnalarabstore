# Dedicated Phone Bridge Relay

Deploy this directory as a separate Node web service (never as part of the store backend). It accepts one authenticated device WebSocket and exposes one bearer-authenticated, allowlisted command endpoint for the ChatGPT plugin.

Required environment values:
- `YAH_PHONE_DEVICE_ID`: UUID assigned to the paired laptop.
- `YAH_PHONE_DEVICE_TOKEN`: random device-only secret, 32+ characters.
- `YAH_PHONE_PLUGIN_TOKEN`: separate random plugin-only secret, 32+ characters.
- `PORT`: supplied by the hosting platform.
- `MCP_ALLOWED_HOSTS`: exact public hostname(s), comma-separated, for the MCP endpoint.

The device connects to `wss://HOST/v1/device/connect` with `Authorization: Bearer DEVICE_TOKEN` and `X-Yaahlan-Device-Id`. The plugin calls `POST /v1/device/commands` with `Authorization: Bearer PLUGIN_TOKEN`.

Only the explicit operations implemented in the local bridge are accepted. The relay has bounded pending requests, a short timeout, a low command rate, one active device connection, and no generic proxy or shell route.

## Hosting caveats

This initial relay uses in-memory session state and supports a single service instance. A free host may sleep, restart, or drop long-lived WebSockets. It is suitable for a controlled connectivity trial, not yet a guaranteed always-on control plane. Do not scale to multiple instances or treat this as production-ready until durable session handling, reconnect tests, audit retention, origin/plugin authentication review, and abuse limits are completed.

## MCP Streamable HTTP endpoint

The relay also exposes a remote MCP endpoint at `POST /mcp`, implemented with the official TypeScript MCP SDK (Streamable HTTP). The six MCP tools are deliberately limited to phone status, screenshot capture, UI inspection, tapping a fresh clickable node, scrolling a fresh scrollable node, and Android Back. The MCP handlers call the same strict relay command dispatcher as the REST endpoint; they do not add shell, computer, or filesystem capabilities.

Set `MCP_ALLOWED_HOSTS` to a comma-separated list of exact public hostnames for this relay (hostnames only, no scheme or path). The MCP route rejects requests whose Host header is not on this list. Both MCP and REST command routes currently require the separate static plugin bearer token; this is temporary for controlled development tests, not the final ChatGPT authentication design. The local Windows bridge uses the independent device token. A ChatGPT plugin must not receive this secret through `mcp.json`; complete the OAuth 2.1/OIDC integration and owner-subject authorization before connecting ChatGPT.

Run relay checks from this directory with `npm run check` and `npm test`. These tests cover command allowlisting and result envelope validation; they do not replace end-to-end testing against a real phone.

For local development, copy `.env.example` to `.env`, run `npm install`, then `npm run check` and `npm test`. The relay loads `.env` with dotenv; the hosting platform's injected environment values take precedence.
