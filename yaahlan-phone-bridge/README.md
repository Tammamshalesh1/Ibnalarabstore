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

## Protocol

The relay authenticates the device on connection and forwards only the strict JSON command envelope:
`{ "type":"command", "requestId":"...", "operation":"...", "args":{} }`.
The bridge replies with a correlated result envelope. The relay validates the operation and result before returning anything to the MCP client.

## Authentication and storage

The relay uses Better Auth for Google-only owner login and the OAuth 2.1 MCP provider. The owner's immutable Google `sub` is checked against `GOOGLE_ALLOWED_SUB`; Google ID tokens are not accepted as MCP tokens. MCP access tokens are audience-bound to the exact `/mcp` resource, short-lived, and restricted by the `phone:control` scope.

Better Auth stores its durable session and OAuth state in a separate Firestore project using the `better-auth-firestore` adapter. The project ID is checked against the production store Firebase project ID and must never be the same. The relay exposes MCP at `POST /mcp`; the old public REST command route is removed.

See [relay README](relay/README.md) and [SECURITY.md](SECURITY.md) for environment variables, Google OAuth redirect URI, Firestore isolation, and release gates.

## Current verification status

The dedicated relay is deployed as the Render web service `yaahlan-phone-bridge` from branch `work/yaahlan-unified-development-20261231`. Its current deployment is a live infrastructure deployment, not proof that ChatGPT OAuth or phone control works end to end.

The relay now runs syntax checks and unit tests automatically before startup, enforces both the allowlisted verified Google email and immutable Google `sub`, and performs a read-only Firestore connectivity preflight against the existing named `default` database in the dedicated project. The preflight result must be checked in Render logs after deployment.

Still unverified: actual deployment of `firestore.rules` to the dedicated Firebase project, Firestore adapter integration under real OAuth load, Google OAuth browser round-trip, ChatGPT loopback callback receipt, MCP discovery/authorization/token audience and scope, and Windows/Android device reconnection. Do not treat the service's `live` status as a successful ChatGPT connection. Keep real phone-control operations gated until those checks pass. The production store Firebase project and store backend must remain untouched.

To stop the local bridge immediately, create `.phone-bridge.stop` in the working directory or press Ctrl+C.
