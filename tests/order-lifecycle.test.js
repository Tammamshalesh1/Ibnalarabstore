"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  planWalletReservation, normalizeSupplierStatus, normalizeSupplierResponseStatus,
  extractSupplierOrderId, extractSupplierResponseDetails, classifySupplierRejectionMessage, planSupplierStatusTransition,
  planOrderSettlement, shouldDispatchSupplierOrder, resolveSupplierPlayerId, isSupplierPlayerIdParam, buildAlayhamOrderPath, buildSupplierStatusLookup, istanbulDayKey
} = require("../order-lifecycle.cjs");

const wallet = () => ({
  walletType: "prepaid",
  balances: { TRY: 1000, USD: 0, SYP: 0 },
  reservedBalances: { TRY: 0, USD: 0, SYP: 0 },
  debts: { TRY: 0, USD: 0, SYP: 0 }
});
const order = (overrides = {}) => ({
  id: "order-500", userId: "customer-1", serviceId: "service-1",
  status: "processing", fulfillment: "api", supplierStatus: "dispatching",
  amount: 120, reservedAmount: 120, currency: "TRY", reservationStatus: "held",
  ...overrides
});

test("prepaid purchase reserves funds without reducing the actual balance", () => {
  const result = planWalletReservation(wallet(), "TRY", 120);
  assert.equal(result.balances.TRY, 1000);
  assert.equal(result.reservedBalances.TRY, 120);
});
test("postpaid purchase reserves available credit and rejects over-limit debt", () => {
  const postpaid = { walletType: "postpaid", creditLimit: 500, creditLimitCurrency: "TRY",
    debts: { TRY: 100 }, reservedBalances: { TRY: 50 } };
  assert.equal(planWalletReservation(postpaid, "TRY", 300).reservedBalances.TRY, 350);
  assert.throws(() => planWalletReservation(postpaid, "TRY", 400), /الحد الائتماني/);
});
test("insufficient prepaid funds and invalid currency never create a reservation", () => {
  assert.throws(() => planWalletReservation(wallet(), "TRY", 1001), /رصيدك المتاح/);
  assert.throws(() => planWalletReservation(wallet(), "EUR", 1), /Invalid wallet/);
});
test("converted TRY service orders reserve, capture, and release the wallet currency (USD)", () => {
  const usdWallet = {
    walletType: "prepaid",
    balances: { TRY: 0, USD: 10, SYP: 0 },
    reservedBalances: { TRY: 0, USD: 0, SYP: 0 },
    debts: { TRY: 0, USD: 0, SYP: 0 }
  };
  const reservation = planWalletReservation(usdWallet, "USD", 2.5);
  assert.equal(reservation.reservedBalances.USD, 2.5);
  const converted = order({
    currency: "USD", amount: 2.5, reservedAmount: 2.5,
    serviceCurrency: "TRY", serviceAmount: 100, exchangeRate: 0.025,
    supplierStatus: "accept"
  });
  const settled = planOrderSettlement(converted, { ...usdWallet, reservedBalances: reservation.reservedBalances }, "completed");
  assert.equal(settled.walletPatch.balances.USD, 7.5);
  assert.equal(settled.walletPatch.reservedBalances.USD, 0);
  const released = planSupplierStatusTransition(
    { ...converted, supplierStatus: "dispatching" },
    { ...usdWallet, reservedBalances: reservation.reservedBalances },
    "reject", "order-500"
  );
  assert.equal(released.walletPatch.reservedBalances.USD, 0);
  assert.equal(released.walletPatch.reservedBalances.TRY, 0);
});

test("normalizes supplier accept, wait, reject, and unknown statuses", () => {
  assert.equal(normalizeSupplierStatus("accepted"), "accept");
  assert.equal(normalizeSupplierStatus("wait"), "wait");
  assert.equal(normalizeSupplierStatus("rejected"), "reject");
  assert.equal(normalizeSupplierStatus("timeout"), "unknown");
});
test("supplier accept completes the order and captures its reservation automatically", () => {
  const reservedWallet = { ...wallet(), reservedBalances: { TRY: 120 } };
  const result = planSupplierStatusTransition(order(), reservedWallet, "accept", "order-500", "تم الشحن فعلياً");
  assert.equal(result.orderPatch.status, "completed");
  assert.equal(result.orderPatch.supplierStatus, "accept");
  assert.equal(result.orderPatch.reservationStatus, "captured");
  assert.equal(result.walletPatch.balances.TRY, 880);
  assert.equal(result.walletPatch.reservedBalances.TRY, 0);
  assert.equal(result.createLedger, true);
  assert.equal(result.capturedAmount, 120);
  assert.equal(result.releaseLock, true);
  assert.equal(result.notify, true);
});
test("supplier wait and timeout preserve funds and active lock", () => {
  for (const status of ["wait", "unknown"]) {
    const result = planSupplierStatusTransition(order(), wallet(), status, "order-500");
    assert.equal(result.orderPatch.status, "processing");
    assert.equal(result.walletPatch, null);
    assert.equal(result.releaseLock, false);
  }
});
test("supplier reject releases the exact reservation and matching lock", () => {
  const result = planSupplierStatusTransition(order(), { ...wallet(), reservedBalances: { TRY: 120 } }, "reject", "order-500", "rejected");
  assert.equal(result.orderPatch.status, "rejected");
  assert.equal(result.orderPatch.reservationStatus, "released");
  assert.equal(result.walletPatch.reservedBalances.TRY, 0);
  assert.equal(result.releaseLock, true);
  assert.equal(result.notify, true);
});
test("supplier reject does not release a different order's lock", () => {
  const result = planSupplierStatusTransition(order(), { ...wallet(), reservedBalances: { TRY: 120 } }, "reject", "another-order");
  assert.equal(result.releaseLock, false);
});
test("supplier reject refuses a missing or mismatched reservation rather than creating a negative balance", () => {
  assert.throws(() => planSupplierStatusTransition(order(), wallet(), "reject", "order-500"), /reservation does not match/);
});
test("terminal supplier outcomes are idempotent and cannot mutate wallet twice", () => {
  const result = planSupplierStatusTransition(order({ status: "rejected", reservationStatus: "released" }), wallet(), "reject", "order-500");
  assert.equal(result.noOp, true);
  assert.equal(result.terminal, true);
});
test("admin completion captures the held amount exactly once and releases the reservation", () => {
  const reservedWallet = { ...wallet(), reservedBalances: { TRY: 120 } };
  const result = planOrderSettlement(order({ supplierStatus: "accept" }), reservedWallet, "completed");
  assert.equal(result.walletPatch.balances.TRY, 880);
  assert.equal(result.walletPatch.reservedBalances.TRY, 0);
  assert.equal(result.reservationStatus, "captured");
  assert.equal(result.createLedger, true);
  assert.equal(result.capturedAmount, 120);
});
test("admin rejection releases a held amount without charging the customer", () => {
  const reservedWallet = { ...wallet(), reservedBalances: { TRY: 120 } };
  const result = planOrderSettlement(order({ supplierStatus: "reject" }), reservedWallet, "rejected");
  assert.equal(result.walletPatch.balances.TRY, 1000);
  assert.equal(result.walletPatch.reservedBalances.TRY, 0);
  assert.equal(result.reservationStatus, "released");
  assert.equal(result.createLedger, false);
});
test("admin cannot complete an API order before supplier acceptance", () => {
  assert.throws(() => planOrderSettlement(order({ supplierStatus: "wait" }), wallet(), "completed"), /acceptance/);
});
test("admin cannot reject an API order without confirmed supplier rejection", () => {
  assert.throws(() => planOrderSettlement(order({ supplierStatus: "accept" }), wallet(), "rejected"), /rejection/);
});
test("postpaid completion converts the held credit into debt once", () => {
  const postpaid = { walletType: "postpaid", creditLimit: 500, creditLimitCurrency: "TRY",
    balances: { TRY: 0 }, debts: { TRY: 100 }, reservedBalances: { TRY: 120 } };
  const result = planOrderSettlement(order({ supplierStatus: "accept" }), postpaid, "completed");
  assert.equal(result.walletPatch.debts.TRY, 220);
  assert.equal(result.walletPatch.reservedBalances.TRY, 0);
});
test("settlement refuses inconsistent reservations and unsupported currencies", () => {
  assert.throws(() => planOrderSettlement(order({ supplierStatus: "accept" }), wallet(), "completed"), /مطابقة الحجز/);
  assert.throws(() => planOrderSettlement(order({ currency: "EUR", supplierStatus: "accept" }), wallet(), "completed"), /غير صالحة/);
});
test("an existing idempotency record never triggers a second supplier dispatch", () => {
  assert.equal(shouldDispatchSupplierOrder({ existing: true }), false);
  assert.equal(shouldDispatchSupplierOrder({ existing: false }), true);
});

test("a later wait or timeout cannot downgrade a confirmed supplier acceptance", () => {
  for (const status of ["wait", "unknown"]) {
    const result = planSupplierStatusTransition(order({ supplierStatus: "accept" }), wallet(), status, "order-500");
    assert.equal(result.noOp, true);
    assert.equal(result.status, "processing");
  }
});


test("supplier response details are extracted only from the matching order", () => {
  const payload = {
    data: [
      { order_uuid: "other-order", status: "reject", code: "X1", message: "wrong phone" },
      { order_uuid: "wanted-order", status: "reject", code: "P400", message: "Phone number is invalid and does not belong to MTN" }
    ]
  };
  assert.deepEqual(extractSupplierResponseDetails(payload, "wanted-order"), {
    code: "P400",
    message: "Phone number is invalid and does not belong to MTN"
  });
});

test("supplier response details combine a root error code with the matching order message", () => {
  const payload = {
    code: "PHONE_INVALID",
    data: [{ order_uuid: "wanted-order", status: "reject", status_message: "Phone number does not belong to MTN" }]
  };
  assert.deepEqual(extractSupplierResponseDetails(payload, "wanted-order"), {
    code: "PHONE_INVALID",
    message: "Phone number does not belong to MTN"
  });
});

test("supplier response details avoid guessing when messages conflict", () => {
  const payload = [
    { order_uuid: "wanted-order", message: "invalid phone" },
    { order_uuid: "wanted-order", message: "invalid account" }
  ];
  assert.deepEqual(extractSupplierResponseDetails(payload, "wanted-order"), { code: "", message: "" });
});

test("generic rejection classifier explains invalid MTN phone numbers in Arabic", () => {
  assert.match(classifySupplierRejectionMessage("Phone number is invalid and does not belong to MTN"), /رقم الهاتف غير صحيح أو لا يتبع/);
  assert.match(classifySupplierRejectionMessage("رقم الهاتف مو صحيح ولا يتبع لشركة MTN"), /رقم الهاتف غير صحيح أو لا يتبع/);
});

test("generic rejection classifier handles account and unavailable product errors", () => {
  assert.match(classifySupplierRejectionMessage("Invalid subscriber account"), /بيانات الحساب أو الاشتراك غير صحيحة/);
  assert.match(classifySupplierRejectionMessage("Product unavailable"), /غير متاح لدى المورد/);
  assert.match(classifySupplierRejectionMessage("unknown supplier issue"), /رفض المورد الطلب/);
});

test("rejection transition stores customer-safe reason and bounded supplier diagnostics", () => {
  const result = planSupplierStatusTransition(
    order(),
    { ...wallet(), reservedBalances: { TRY: 120 } },
    "reject",
    "order-500",
    {
      customerMessage: "رقم الهاتف غير صحيح أو لا يتبع لشركة الاتصالات المطلوبة.",
      code: "P400",
      message: "Phone number is invalid"
    }
  );
  assert.match(result.orderPatch.supplierStatusDetail, /رقم الهاتف/);
  assert.equal(result.orderPatch.supplierCode, "P400");
  assert.equal(result.orderPatch.supplierMessage, "Phone number is invalid");
  assert.equal(result.orderPatch.reservationStatus, "released");
});

test("supplier status parser selects only the exact matching order UUID", () => {
  const payload = [
    { order_uuid: "other-order", status: "reject" },
    { order_uuid: "wanted-order", status: "accept" }
  ];
  assert.equal(normalizeSupplierResponseStatus(payload, "wanted-order"), "accept");
  assert.equal(normalizeSupplierResponseStatus(payload, "missing-order"), "unknown");
});
test("supplier status parser rejects ambiguous or conflicting responses", () => {
  assert.equal(normalizeSupplierResponseStatus([{ status: "accept" }, { status: "reject" }], "wanted-order"), "unknown");
  assert.equal(normalizeSupplierResponseStatus([{ order_uuid: "wanted-order", status: "wait" }, { order_uuid: "wanted-order", status: "accept" }], "wanted-order"), "unknown");
});

test("supplier status parser accepts a single returned order when supplier replaces our UUID with its own ID", () => {
  const payload = {
    status: "OK",
    data: [{ order_id: "ID_61303dcb06058f20", status: "accept" }]
  };
  assert.equal(normalizeSupplierResponseStatus(payload, "our-internal-order-uuid"), "accept");
});

test("supplier status parser supports documented done and fail terminal states", () => {
  assert.equal(normalizeSupplierResponseStatus({ status: "OK", data: [{ order_id: "ID_done", status: "done" }] }, "our-uuid"), "accept");
  assert.equal(normalizeSupplierResponseStatus({ status: "OK", data: [{ order_id: "ID_fail", status: "fail" }] }, "our-uuid"), "reject");
});

test("supplier status parser does not guess when multiple unmatched returned orders exist", () => {
  const payload = { status: "OK", data: [
    { order_id: "ID_one", status: "accept" },
    { order_id: "ID_two", status: "reject" }
  ] };
  assert.equal(normalizeSupplierResponseStatus(payload, "our-uuid"), "unknown");
});

test("API supplier orders cannot be settled or status-updated without a held reservation", () => {
  const released = order({ reservationStatus: "released", supplierStatus: "accept" });
  assert.throws(() => planOrderSettlement(released, wallet(), "completed"), /active wallet reservation/);
  assert.throws(() => planSupplierStatusTransition(released, wallet(), "wait", "order-500"), /active wallet reservation/);
});

test("supplier external order ID is extracted from explicit supplier order fields only", () => {
  assert.equal(extractSupplierOrderId({ status: "OK", data: [{ order_id: "ID_123", status: "accept" }] }, "internal-uuid"), "ID_123");
  assert.equal(extractSupplierOrderId({ data: [{ order_id: "internal-uuid", status: "accept" }] }, "internal-uuid"), "");
  assert.equal(extractSupplierOrderId({ data: [{ order_id: "ID_A" }, { order_id: "ID_B" }] }, "internal-uuid"), "");
});
test("supplier status parser matches external ID even when response also includes internal UUID", () => {
  const payload = { data: [{ order_uuid: "internal-uuid", order_id: "ID_123", status: "accept" }] };
  assert.equal(normalizeSupplierResponseStatus(payload, "ID_123"), "accept");
});
test("supplier unknown response never captures or releases wallet funds", () => {
  const result = planSupplierStatusTransition(order(), wallet(), "unknown", "order-500");
  assert.equal(result.orderPatch.status, "processing");
  assert.equal(result.walletPatch, null);
  assert.equal(result.notify, false);
});
test("supplier accept cannot capture funds if reservation does not match", () => {
  assert.throws(() => planSupplierStatusTransition(order(), wallet(), "accept", "order-500"), /مطابقة الحجز/);
});

test("admin can manually complete an unknown API result after verification", () => {
  const reservedWallet = { ...wallet(), reservedBalances: { TRY: 120 } };
  const result = planOrderSettlement(order({ supplierStatus: "unknown" }), reservedWallet, "completed", { adminOverride: true });
  assert.equal(result.walletPatch.balances.TRY, 880);
  assert.equal(result.walletPatch.reservedBalances.TRY, 0);
  assert.equal(result.reservationStatus, "captured");
});
test("admin can manually reject an unknown API result and release its reservation", () => {
  const reservedWallet = { ...wallet(), reservedBalances: { TRY: 120 } };
  const result = planOrderSettlement(order({ supplierStatus: "unknown" }), reservedWallet, "rejected", { adminOverride: true });
  assert.equal(result.walletPatch.balances.TRY, 1000);
  assert.equal(result.walletPatch.reservedBalances.TRY, 0);
  assert.equal(result.reservationStatus, "released");
});
test("unknown API results cannot be settled without explicit admin override", () => {
  assert.throws(() => planOrderSettlement(order({ supplierStatus: "unknown" }), wallet(), "completed"), /admin override/);
  assert.throws(() => planOrderSettlement(order({ supplierStatus: "unknown" }), wallet(), "rejected"), /admin override/);
});

test("an unknown exact-match record blocks fallback to another order's known status", () => {
  const payload = { data: [
    { order_id: "wanted-supplier-id", status: "processing_unknown" },
    { order_id: "another-order", status: "accept" }
  ] };
  assert.equal(normalizeSupplierResponseStatus(payload, "wanted-supplier-id"), "unknown");
});

test("supplier ID extraction accepts an explicit ID_ value when returned as id", () => {
  assert.equal(extractSupplierOrderId({ data: [{ id: "ID_61303dcb06058f20", status: "accept" }] }, "internal-uuid"), "ID_61303dcb06058f20");
  assert.equal(normalizeSupplierResponseStatus({ data: [{ id: "ID_61303dcb06058f20", status: "accept" }] }, "internal-uuid"), "accept");
});

test("root accept status is not made ambiguous by an ID-only data wrapper", () => {
  const payload = { status: "accept", data: { order_id: "ID_123" } };
  assert.equal(normalizeSupplierResponseStatus(payload, "internal-uuid"), "accept");
});
test("unknown explicit status records still block an unrelated known result", () => {
  const payload = { data: [
    { order_id: "ID_unknown", status: "pending_review" },
    { order_id: "ID_other", status: "accept" }
  ] };
  assert.equal(normalizeSupplierResponseStatus(payload, "missing-id"), "unknown");
});

test("supplier successful/completed result words normalize to accepted", () => {
  for (const value of ["successful", "completed", "complete", "finished", "succeeded", "accepted", "done"]) {
    assert.equal(normalizeSupplierStatus(value), "accept", value);
  }
});

test("Istanbul day key uses Turkey local calendar date across UTC midnight", () => {
  assert.equal(istanbulDayKey(new Date("2026-12-11T21:30:00.000Z")), "2026-12-12");
  assert.equal(istanbulDayKey(new Date("2026-12-11T20:30:00.000Z")), "2026-12-11");
});

test("supplier playerId aliases are excluded from extra supplier parameters", () => {
  for (const key of ["playerId", "player_id", "USER_ID", "uid", "الآيدي", "معرف اللاعب", "رقم المستخدم"]) {
    assert.equal(isSupplierPlayerIdParam(key), true, key);
  }
  for (const key of ["server", "zone", "email", "package_id"]) {
    assert.equal(isSupplierPlayerIdParam(key), false, key);
  }
});

test("supplier playerId resolves Arabic player/user ID parameter labels", () => {
  for (const key of ["الآيدي", "الايدي", "الاي دي", "معرف اللاعب", "رقم اللاعب", "معرف المستخدم"]) {
    assert.equal(resolveSupplierPlayerId("", { [key]: "1720501" }), "1720501", key);
  }
  assert.equal(resolveSupplierPlayerId("", { unrelated: "1720501" }), "");
  assert.equal(resolveSupplierPlayerId("explicit-target", { "الآيدي": "other" }), "explicit-target");
});

test("supplier playerId falls back to USER_ID when the customer form uses a named parameter", () => {
  assert.equal(resolveSupplierPlayerId("", { USER_ID: "111561942" }), "111561942");
  assert.equal(resolveSupplierPlayerId("94658674", { USER_ID: "111561942" }), "94658674");
  assert.equal(resolveSupplierPlayerId("", { player_id: "12345" }), "12345");
  assert.equal(resolveSupplierPlayerId("", { email: "customer@example.com" }), "");
});

test("supplier status lookup uses supplier order IDs without uuid=1 and falls back to UUID mode", () => {
  assert.deepEqual(buildSupplierStatusLookup({ supplierOrderId: "ID_b8ea0d67cfafa1f4", supplierOrderUuid: "internal-uuid" }), { id: "ID_b8ea0d67cfafa1f4", useUuid: false });
  assert.deepEqual(buildSupplierStatusLookup({ supplierOrderUuid: "internal-uuid" }), { id: "internal-uuid", useUuid: true });
  assert.equal(buildSupplierStatusLookup({}), null);
});


test("supplier playerId strips a leading USER ID label and sends only the identifier", () => {
  assert.equal(resolveSupplierPlayerId("USER ID: 108493512"), "108493512");
  assert.equal(resolveSupplierPlayerId("USER_ID: 108493512"), "108493512");
  assert.equal(resolveSupplierPlayerId("PLAYER ID: 108493512"), "108493512");
  assert.equal(resolveSupplierPlayerId("الآيدي: 108493512"), "108493512");
  assert.equal(resolveSupplierPlayerId("108493512"), "108493512");
});

test("supplier playerId recognizes instructional Arabic and English field labels", () => {
  for (const key of [
    "أدخل أيدي اللاعب", "أدخل_أيدي_اللاعب", "ادخل ايدي اللاعب",
    "Enter Player ID", "Enter User ID", "أيدي اللاعب", "ايدي المستخدم"
  ]) {
    assert.equal(isSupplierPlayerIdParam(key), true, key);
  }
  assert.equal(resolveSupplierPlayerId("", { "أدخل_أيدي_اللاعب": "6010574" }), "6010574");
  assert.equal(resolveSupplierPlayerId("أدخل أيدي اللاعب: 6010574"), "6010574");
  assert.equal(resolveSupplierPlayerId("Enter Player ID: 6010574"), "6010574");
});

test("Alayham order URL canonicalizes player ID and preserves unrelated product parameters", () => {
  const path = buildAlayhamOrderPath(
    "SO MATCH", 100000, "أدخل أيدي اللاعب: 6010574",
    { "أدخل_أيدي_اللاعب": "6010574", server: "EU", package_id: "42", zone: "middle-east" },
    "internal-order-uuid"
  );
  const [pathname, queryString] = path.split("?");
  const query = new URLSearchParams(queryString);
  assert.equal(pathname, "/client/api/newOrder/SO%20MATCH/params");
  assert.equal(query.get("playerId"), "6010574");
  assert.equal(query.get("qty"), "100000");
  assert.equal(query.get("order_uuid"), "internal-order-uuid");
  assert.equal(query.get("server"), "EU");
  assert.equal(query.get("package_id"), "42");
  assert.equal(query.get("zone"), "middle-east");
  assert.equal(query.has("أدخل_أيدي_اللاعب"), false);
  assert.equal([...query.keys()].filter(key => key === "playerId").length, 1);
});
