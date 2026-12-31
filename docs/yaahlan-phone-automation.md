# Yaahlan Direct Diamond Service

## Service identity and pricing

- Customer-facing name: `ياأهلان`.
- Internal name: `yaahlan_diamonds_direct`.
- Stable service ID: `yaahlan_diamonds_direct_v1`.
- Provider marker: `yaahlan_phone` (a phone-mediated service, not an AlayhamCell supplier).
- Currency: TRY.
- Customer input: Yaahlan User ID.
- Quantity: whole diamonds, minimum 1,000 and maximum 10,000,000.
- The four quantity bands are fixed; the store owner may edit their unit prices.

| Quantity | Price per diamond |
|---:|---:|
| 1,000–25,999 | 0.105 TRY |
| 26,000–51,999 | 0.100961538461538461 TRY |
| 52,000–267,499 | 0.098130841121495327 TRY |
| 267,500–10,000,000 | 0.097222222222222222 TRY |

The service is a code-defined catalog entry. It bypasses the AlayhamCell approved-product list, supplier price refresh, and supplier purchase API. It also bypasses per-user custom prices and markup percentages. Tier bounds and the service ID are fixed in code; only the owner-authorized tier prices and enabled state are configurable.

## Order and wallet flow

The store creates the order and its private `phoneTopupQueue` delivery record in one Firestore transaction. The `orders` document remains the source of truth for whether a request may be executed. The wallet amount is reserved when the order is accepted, captured only after a confirmed transfer, released only after an explicit invalid-recipient rejection, and kept held when the result is uncertain.

The existing phone-agent routes are:

- `GET /api/phone-agent/next`
- `POST /api/phone-agent/orders/:orderId/claim`
- `POST /api/phone-agent/orders/:orderId/start`
- `POST /api/phone-agent/orders/:orderId/result`
- `POST /api/phone-agent/orders/:orderId/merchant-balance-low`

The result callback may include the merchant's remaining diamond balance. After a confirmed successful transfer and settlement, the backend sends a separate Telegram notification with the order display number and the remaining balance. If the phone cannot read the balance, it reports it as unavailable; it never estimates it. Rejected and uncertain results do not trigger the success balance notification.

## Android phone agent

- Package: `net.ibnalarabstore.yaahlanagent`.
- Target Yaahlan package: `com.immomo.biz.yaahlan`.
- Current reconciliation version: `0.5.22` (versionCode 27).
- The dedicated Android phone executes orders after setup; ADB and a laptop are not required for normal operation.
- The user enters the shared agent token manually. It is stored encrypted using Android Keystore; the token must never be committed or embedded in the APK.
- Accessibility and monitoring/execution must be enabled explicitly by the user. Installation alone does not start order execution.
- The queue monitor polls every 10 seconds while the user-started monitor is active and processes one order at a time.
- The agent does not log in, log out, or change the Yaahlan account/device association.

## Screen navigation and preflight

1. If Yaahlan is not in the foreground, the agent opens the installed app and waits for the UI to settle.
2. It follows verified navigation labels such as `أنا`, `المحفظة`, and `المساعد`. A spelling variant such as `محفظتي` may be normalized internally, but the canonical app label remains `المحفظة`.
3. It proceeds only when the visible UI confirms the transfer screen and the expected editable fields. An unknown popup, daily-task window, unexpected screen, non-empty field, or mismatch stops the flow rather than causing speculative taps.
4. Both transfer fields must be empty. The agent reads the merchant balance before claiming an order. If the balance is missing or insufficient, the order remains queued and no transfer is started. If a second check after claim finds insufficient balance, the backend releases only the matching claim that has not started; a claim with a recorded start is never released.
5. It displays the merchant balance and requested quantity in the foreground-service notification without exposing the customer's User ID. It then claims the order, enters the exact User ID and quantity, and reads both fields again. It does not call `start` unless both values match the order exactly.
6. It records `start` before pressing `تحويل`. A confirmation dialog is accepted only when the same User ID and quantity are both visible.
7. It waits for the result and classifies it as completed, rejected, or uncertain. A daily in-app task is a separate one-time workflow, not an account login/logout operation.

Observed labels and timings are not a guarantee that every future Yaahlan UI version will behave identically. Changed screens require review before automation continues.

## Result classification and duplicate protection

- **Completed:** a known success signal or an exact merchant-balance decrease equal to the requested quantity is observed, the exact User ID and quantity are visible together, and the server accepts the cropped proof image before settling the wallet reservation.
- **Rejected:** only an explicit configured invalid-recipient message or an explicit `user not found` result qualifies, and the merchant balance must remain unchanged. The agent sends the backend's canonical `user not found` reason.
- **Uncertain:** network failure after start, insufficient evidence, ambiguous UI text, unreadable balance, screenshot failure, or any other unclear result. The reservation stays held and the order is not automatically retried.
- Generic errors, insufficient merchant balance, and connectivity problems are never classified as an invalid customer ID.
- A timeout while the start request is in flight is treated as ambiguous to prevent duplicate transfers.

## Proof capture and privacy

- Android 11 and later use the Accessibility screenshot API. Android 8–10 use the official MediaProjection consent and a visible foreground capture service.
- The live accessibility tree is grouped into row-like containers. Recipient ID, debit amount, and timestamp must match within the same row; matching values scattered across different rows are not accepted.
- Learned video history regions may narrow the search, but they never prove a transaction. Exact live row evidence remains mandatory.
- Screenshot coordinate dimensions are checked against the active display session. Unsafe or overbroad crops are rejected.
- Full screenshots and extracted video frames are processed in memory. User-initiated recordings/imports are retained as source video files in the app-private archive for local reprocessing; they are not uploaded. Raw OCR text and full screenshots are not persisted as learning records. Only a cropped proof for a confirmed successful transfer is uploaded.
- The backend validates the PNG signature and verifies that the proof's User ID and quantity match the claimed queue item. The image is stored in the private `phoneTopupProofs/{orderId}` collection; Firestore client rules do not expose that collection.
- The order stores only the proof-available marker and the customer completion reply `تم الشحن بنجاح`. Customers retrieve proof only through the authenticated order-owner endpoint.

## Offline OCR and cumulative visual learning

- Arabic/English OCR models are bundled in the APK, copied to app-private storage, and checked against pinned hashes. No runtime model download is required.
- Live OCR, video-frame OCR, touch-indicator detection, safe-label extraction, and tap/history-region analysis run locally on the phone. There is no remote UI-understanding/Gemini route; screenshot bytes are never sent for AI analysis.
- Learning records contain only allowlisted UI labels, screen signatures, normalized coordinates, confidence values, and timing metadata. Raw OCR text, customer IDs, transaction amounts, screenshots, and video frames are not stored as learning data.
- Video learning correlates safe labels and visible tap indicators with frames. Repeated tap positions are eligible for recall only when the current screen independently contains the exact target label and the screen signature matches the learned observations.
- Learned coordinates are navigation hints, not proof. A learned history region only narrows proof search; exact live evidence is still required.
- Local learning is cumulative. Correcting one classification must not delete unrelated learning records. Source videos remain in app-private storage until app data is cleared or the app is uninstalled; there is not yet a dedicated per-video delete control.
- In-app page navigation maintains a back history, so Back returns to the previous page instead of exiting the app immediately.

## Operational safety

- The agent never purchases diamonds, credit, or promotional offers.
- It does not automatically retry an uncertain transfer.
- No agent token or signing private key belongs in GitHub or the APK.
- The phone must remain in a state where the user-started foreground monitoring service and required Android permissions are active. Android and manufacturer battery policies may still stop background work.
- This reconciliation has not yet been validated on the target phone or against a live Yaahlan transfer. Build, unit-test, and device-validation results must be recorded separately; no APK should be described as production-ready until device validation succeeds.
