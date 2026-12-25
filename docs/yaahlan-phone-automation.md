# Yaahlan Direct Diamond Service

## Service identity
- Customer-facing name: `ياأهلان`.
- Internal name: `yaahlan_diamonds_direct`.
- Stable service ID: `yaahlan_diamonds_direct_v1`.
- Internal provider marker: `yaahlan_phone` (not an AlayhamCell provider).
- Store category: `ياأهلان`.
- Fixed rate: 1,060 TRY per 10,000 diamonds (0.106 TRY per diamond).
- Quantity: whole diamonds, minimum 1,000, maximum 1,000,000,000.
- Customer input: Yaahlan User ID.

## Order and wallet flow
The store creates the order and its private `phoneTopupQueue` record in one Firestore transaction. The wallet amount is reserved when the order is accepted. The reservation is captured only after the phone agent reports a confirmed transfer, released after a confirmed invalid-user rejection, and kept held if the phone result is uncertain.

The service is a local code-defined catalog entry and bypasses the AlayhamCell approved-product list, supplier price refresh, and supplier purchase API. The fixed rate also bypasses per-user custom prices and markup percentages.

The phone queue is a delivery index only. The `orders` document remains the source of truth for whether a request may be executed. The existing routes remain:
- `GET /api/phone-agent/next`
- `POST /api/phone-agent/orders/:orderId/claim`
- `POST /api/phone-agent/orders/:orderId/start`
- `POST /api/phone-agent/orders/:orderId/result`

No route, request payload, queue schema, wallet reservation, or settlement contract is changed by Android agent version 0.4.0.

## Android phone agent (version 0.4.0)
- Package: `net.ibnalarabstore.yaahlanagent`.
- Target Yaahlan package: `com.immomo.biz.yaahlan`.
- The agent runs on the dedicated Android phone. It does not require ADB or a laptop to execute orders after installation and setup.
- The user must enter the shared agent token manually. It is stored encrypted with AES/GCM using a key held in Android Keystore; the token must never be committed to the repository or embedded in the APK.
- The user must enable the agent's Accessibility service and explicitly start monitoring/execution from the app. Monitoring is not enabled automatically at installation.
- The agent polls the existing queue every 60 seconds and processes at most one order per polling cycle.
- It never logs in, logs out, or changes the Yaahlan account/device association.

## Screen navigation and preflight
When a queued request is available:
1. If Yaahlan is not in the foreground, the agent launches the installed app and waits 6 seconds. It taps «تخطي» only when both «إعلان» and «تخطي» are visible together; an unknown popup is not dismissed speculatively.
2. It follows the previously observed navigation labels `أنا`, `محفظتي`, and `المساعد`, waiting 3 seconds between taps.
3. It proceeds only when the visible Accessibility tree confirms the transfer screen: `معرّف التحويل`, `عدد الماسات`, `تحويل`, `رصيد حساب التاجر`, and exactly two editable fields.
4. It requires both fields to be empty and reads the merchant diamond balance before claiming the order. If the balance is missing or insufficient, the order remains queued and no transfer is started.
5. It displays the merchant balance and requested quantity in the foreground-service notification without exposing the User ID. It then claims the order, enters the exact User ID and quantity, then reads both fields again. It does not call `start` unless both values match the order exactly.
6. It records `start` before pressing `تحويل`. If a confirmation dialog appears, the agent confirms it only when the same User ID and quantity are both visible.
7. It waits for the result screen and evaluates success, invalid ID, or uncertain outcome. A daily-task window, unknown popup, unexpected screen, non-empty field, or mismatch stops the shipping process rather than causing speculative taps; the daily task remains a separate one-time workflow.

The navigation labels and timing are known observations, not a guarantee that every future Yaahlan UI version will behave identically. Any changed screen must be reviewed before automation continues.

## Result classification and duplicate protection
- **Completed:** a known success phrase appears or the merchant balance decreases by exactly the requested quantity, and the exact User ID and quantity are both visible on the result screen. A cropped proof image must also be captured and accepted by the server before the wallet reservation is settled.
- **Rejected:** only the explicit configured Yaahlan invalid-ID message `تعذر الشحن تحقق من الايدي الصحيح` or an explicit `user not found` result qualifies, and the merchant balance must remain unchanged. The Android agent maps the configured Arabic invalid-ID message to the backend's canonical `user not found` reason.
- **Uncertain:** network failures after start, insufficient evidence, ambiguous UI text, an unreadable balance, a screenshot failure, or any other unclear result. The reservation stays held and the order is not automatically retried.
- A timeout while the start request is in flight is treated as ambiguous; the agent reports uncertainty rather than risking a duplicate transfer.
- The agent never labels generic errors, insufficient merchant balance, or connectivity problems as an invalid customer ID.

## Cropped proof image and privacy
- On Android 11 and later, the Accessibility service uses Android's screenshot API.
- On Android 8–10, the app asks for the official Android MediaProjection consent before starting execution, then uses a visible foreground screen-capture service.
- The capture routine locates the exact User ID and quantity in the Accessibility tree, crops around those two bounds with a small margin, and rejects overbroad crops. PNG size is limited to 600 KiB.
- The full screenshot is never saved to the gallery or persistent storage. The cropped proof is created in memory and uploaded only for a verified completed result.
- The backend checks the PNG signature and verifies that the proof's User ID and quantity match the claimed queue item.
- The image is stored separately in the private `phoneTopupProofs/{orderId}` Firestore collection. The order stores only `phoneProofAvailable` and the customer reply `تم الشحن بنجاح`.
- The customer can retrieve the proof only through the authenticated order-owner endpoint. Firestore client rules do not expose the proof collection.
- If the exact ID and quantity cannot be located, or the crop cannot be captured safely, the result remains uncertain; the wallet is not settled and no success reply is sent.

## Merchant balance notification
The original Telegram notification is sent when the customer order is created. After the phone agent confirms a successful transfer and the backend settles the customer wallet reservation, the agent includes the merchant's remaining diamond balance read from Yaahlan. The backend sends a second, separate Telegram message containing the order display number and remaining diamonds. A missing or unreadable balance is reported as unavailable rather than guessed. Rejected and uncertain results do not send this balance notification.

## Non-goals and safety boundaries
- The agent never purchases diamonds, credit, or promotional offers.
- It does not interact with other applications.
- It does not use a cloud AI service for screen interpretation; visible UI labels and proof matching are processed locally.
- Local UI learning remains cumulative. Incorrect classifications should be corrected or extended without deleting unrelated prior learning records.
- A daily in-app task such as the midnight task is not an account login operation. It must be handled as its own one-time task workflow and must not cause the agent to log in or out of the Yaahlan account.
- No real purchase or customer transfer is used as a development test.

## Validation status
Android agent 0.4.0 was compiled and packaged in Vercel Sandbox; `lintDebug` also completed successfully with non-blocking warnings. No ADB device was attached to the build environment, so the APK has not yet been validated on the Redmi 8 or against the live Yaahlan UI. No real transfer has been executed during development. Device validation is still required before production use.
