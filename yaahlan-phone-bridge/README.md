# Yaahlan Secure Phone Bridge

This package is deliberately separate from the production store backend and from the existing Yaahlan order-fulfilment agent.

## Current scope

The Windows 10 Pro laptop runs this process locally. It connects to the Android phone over USB using ADB, then opens an outbound authenticated TLS WebSocket to a separately hosted relay. No inbound router port is required and the ADB daemon must remain bound to USB/local transport only.

The bridge exposes a strict operation allowlist only:

- `screen.capture`: return a bounded PNG screenshot.
- `ui.inspect`: return visible accessibility hierarchy nodes and a short-lived snapshot ID.
- `ui.tap`: tap a node only when its ID and bounds came from the most recent hierarchy snapshot.
- `ui.scroll`: scroll a live scrollable node in a named direction, using its observed bounds.
- `nav.back`: Android Back key.

It does not expose arbitrary shell, arbitrary ADB arguments, file browsing, app installation, account credentials, or general computer access. Every command has a request ID, deadline, strict schema, and bounded response. The local emergency stop is Ctrl+C or setting the stop file described below.

## Requirements

- Windows 10 Pro (Build 19041 or later).
- Node.js 22.12+.
- Android Platform Tools (ADB) installed locally.
- Redmi Note 8 connected by USB with USB debugging explicitly authorized.
- A dedicated relay URL and device pairing token. Do not reuse the store's phone-agent token.

## Configuration

Copy `.env.example` to `.env` and set:

- `YAH_PHONE_RELAY_WSS`: relay URL beginning with `wss://`.
- `YAH_PHONE_DEVICE_ID`: UUID assigned during pairing.
- `YAH_PHONE_DEVICE_TOKEN`: random one-time/rotatable device secret (32+ characters).
- `YAH_PHONE_ADB_PATH`: optional absolute path to `adb.exe`.
- `YAH_PHONE_ADB_SERIAL`: optional exact USB device serial; required if more than one device is attached.

Never commit `.env`, pairing tokens, screenshots, or device dumps.

## Local start

```powershell
npm install
npm run check
npm start
```

Before enabling remote control, verify locally that `adb devices -l` shows exactly the intended phone as `device`. The bridge refuses ambiguous/multiple devices unless an exact serial is configured.

## Protocol (relay contract)

The relay must authenticate the device on connection and forward only JSON envelopes with:
`{ "type":"command", "requestId":"...", "operation":"...", "args":{} }`.
The bridge replies with `{ "type":"result", "requestId":"...", "ok":true|false, "data":... }`.

The relay must independently authenticate the ChatGPT client through the final OAuth flow, authorize the owner and paired device, enforce scopes/rate limits, and never expose a generic proxy or arbitrary command endpoint. The current static bearer gate is temporary for development tests only. Commands must be correlated with the connected device and time out quickly.

## Important implementation status

The local bridge and a dedicated relay with an MCP Streamable HTTP endpoint are now implemented in this branch. They are not yet deployed or end-to-end verified. Pairing UX, a Windows installer/service wrapper, operational hardening, and real-device tests remain outstanding. No production service is changed or deployed by this package.

## ChatGPT tool contract

`openapi.yaml` documents the restricted REST fallback contract. The relay also implements the actual MCP Streamable HTTP endpoint at `/mcp` using the official TypeScript MCP SDK. The MCP endpoint exposes six narrowly scoped tools and currently uses a separate static bearer gate plus an exact `MCP_ALLOWED_HOSTS` host allowlist for controlled development testing. This is not yet the final OAuth authorization flow for a remote ChatGPT plugin. Agent Plugins does not permit embedding bearer credentials in `mcp.json`; before creating or connecting the plugin, integrate a verified OAuth 2.1/OIDC identity provider with PKCE, protected-resource metadata, short-lived scoped tokens, and an owner-only subject allowlist. Do not configure a ChatGPT connector until that flow is deployed and verified.

## Windows 10 Pro preparation

Install Node.js 22.12 or later and Android Platform Tools. Connect the Redmi Note 8 by USB, enable USB debugging, and authorize this computer on the phone. From PowerShell in this directory:

```powershell
Copy-Item .env.example .env
npm install
npm run check
npm test

# In the relay subdirectory, install its own dependencies and run its tests:
cd relay
npm install
npm run check
npm test
```

Fill the three device settings in `.env` using the dedicated relay's pairing output. Keep the file private. Set `YAH_PHONE_ADB_SERIAL` to the exact USB serial if more than one ADB device is connected. Do not run with wireless debugging enabled as a substitute for USB pairing.

To stop immediately, create `.phone-bridge.stop` in the working directory or press Ctrl+C. Remove the stop file only when intentionally restarting the bridge.
