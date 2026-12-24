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

The agent checks the merchant diamond balance before claiming an order. If the balance is insufficient, the order stays queued and the customer reservation stays held. Once execution has started, an ambiguous result is marked `uncertain` and is never automatically retried, preventing duplicate transfers. Only an explicit `not found` result shown by Yaahlan for the entered user ID/recipient is classified as `rejected`; that releases the reserved wallet amount and shows the customer exactly `تعذر الشحن، تحقق من الآيدي الصحيح.`. No other error may reject an order. Generic errors, insufficient balance, network failures, permission failures, and unclear messages remain `uncertain` and do not accuse the customer of entering a wrong ID. Resolve uncertain orders manually after checking the phone's transfer history.

Do not commit the agent token. The service and agent are not active in the live store until this feature branch is reviewed, deployed, and the same secret is configured on the backend and laptop.

## Customer completion reply and screenshot proof

A `completed` result must be based on a verified successful transfer outcome from the execution flow; the presence of the User ID and quantity on screen is not, by itself, proof that a transfer succeeded. The normal Yaahlan result screen exposes only the exact customer User ID and diamond quantity; do not assume a success banner or a label for the ID. The Android-native helper crops around those two exact values only, with a strict crop-area guard, and its caller must explicitly establish verified transfer success before requesting the screenshot. The helper and authenticated result-upload methods are not yet connected to a complete native order-execution loop. The PNG is size-limited and sent with the completion callback; the backend checks its PNG signature and verifies that the supplied User ID and quantity match the claimed queue item before settling the wallet.

The image is stored separately in the private `phoneTopupProofs/{orderId}` Firestore collection so it does not inflate the customer's live order-list snapshots. The order stores only `phoneProofAvailable` and the exact customer reply `تم الشحن بنجاح`. The customer can retrieve the image only through the authenticated order-owner endpoint; Firestore client rules do not expose the proof collection. The customer order history displays the text `تم الشحن بنجاح` and then the screenshot. If the phone cannot capture a valid image, or the result screen does not visibly include both the target ID and quantity, the order is left `uncertain` and the wallet reservation remains held; the system does not send a success reply or retry the transfer.

## Administrator Telegram balance notification

The original Telegram notification is sent when the customer order is created. After the phone agent confirms a successful transfer and the backend settles the customer wallet reservation, the agent includes the merchant's remaining diamond balance read from the Yaahlan app. The backend sends a second, separate Telegram message containing the order display number and remaining diamonds. This notification is sent only for a confirmed `completed` result; rejected or uncertain results do not send it. A missing or unreadable balance is explicitly reported as unavailable rather than guessed. The result callback is retried by the phone agent, and the backend uses a per-order Telegram event key to prevent duplicate messages.
