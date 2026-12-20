# Yaahlan Direct Diamond Service

- Customer-facing name: `ياأهلان`.
- Internal name: `yaahlan_diamonds_direct`.
- Stable service ID: `yaahlan_diamonds_direct_v1`.
- Internal provider marker: `yaahlan_phone` (not an AlayhamCell provider).
- Store category: `ياأهلان`.
- Fixed rate: 1,060 TRY per 10,000 diamonds (0.106 TRY per diamond).
- Quantity: whole diamonds, minimum 1,000, maximum 1,000,000,000.
- Customer input: Yaahlan User ID.

## Order and wallet flow

The store creates the order and a private `phoneTopupQueue` record in one Firestore transaction. The wallet amount is reserved when the order is accepted. The reservation is captured only after the phone agent reports a confirmed transfer, released after a confirmed failure, and kept held if the phone result is uncertain.

The service is a local code-defined catalog entry and bypasses the AlayhamCell approved-product list, supplier price refresh, and supplier purchase API. The fixed rate also bypasses per-user custom prices and markup percentages.

## Phone agent

The Windows agent uses the connected Android phone through ADB. It does not log in, log out, or change accounts. Keep the Yaahlan app open on its diamond-transfer screen with the `معرّف التحويل` and `عدد الماسات` fields visible.

Configure these environment variables outside the repository:

- `YAAHLAN_PHONE_AGENT_API`: the backend base URL.
- `YAAHLAN_PHONE_AGENT_TOKEN`: a random secret of at least 32 characters; configure the same value on the backend and the laptop.
- `ADB_PATH`: optional full path to `adb.exe` (defaults to `C:\\USB_ADB78780\\adb.exe`).

Run `npm run agent:yaahlan:dry-run` to verify the phone screen without reading the order queue or sending a transfer. Run `npm run agent:yaahlan` to poll and execute queued orders after the backend secret is configured.

The agent checks the merchant diamond balance before claiming an order. If the balance is insufficient, the order stays queued and the customer reservation stays held. Once execution has started, an ambiguous result is marked `uncertain` and is never automatically retried, preventing duplicate transfers. Resolve uncertain orders manually after checking the phone's transfer history.

Do not commit the agent token. The service and agent are not active in the live store until this feature branch is reviewed, deployed, and the same secret is configured on the backend and laptop.
