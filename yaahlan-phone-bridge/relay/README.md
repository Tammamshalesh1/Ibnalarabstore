# Dedicated Phone Bridge Relay

Deploy this directory as a separate Node web service (never as part of the store backend). It accepts one authenticated device WebSocket and exposes one bearer-authenticated, allowlisted command endpoint for the ChatGPT plugin.

Required environment values:
- `YAH_PHONE_DEVICE_ID`: UUID assigned to the paired laptop.
- `YAH_PHONE_DEVICE_TOKEN`: random device-only secret, 32+ characters.
- `YAH_PHONE_PLUGIN_TOKEN`: separate random plugin-only secret, 32+ characters.
- `PORT`: supplied by the hosting platform.

The device connects to `wss://HOST/v1/device/connect` with `Authorization: Bearer DEVICE_TOKEN` and `X-Yaahlan-Device-Id`. The plugin calls `POST /v1/device/commands` with `Authorization: Bearer PLUGIN_TOKEN`.

Only the explicit operations implemented in the local bridge are accepted. The relay has bounded pending requests, a short timeout, a low command rate, one active device connection, and no generic proxy or shell route.

## Hosting caveats

This initial relay uses in-memory session state and supports a single service instance. A free host may sleep, restart, or drop long-lived WebSockets. It is suitable for a controlled connectivity trial, not yet a guaranteed always-on control plane. Do not scale to multiple instances or treat this as production-ready until durable session handling, reconnect tests, audit retention, origin/plugin authentication review, and abuse limits are completed.
