"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  planWalletReservation, normalizeSupplierStatus, normalizeSupplierResponseStatus,
  extractSupplierOrderId, extractSupplierResponseDetails, extractSupplierReplay, classifySupplierRejectionMessage, planSupplierStatusTransition,
  planOrderSettlement, shouldDispatchSupplierOrder, resolveSupplierPlayerId, isSupplierPlayerIdParam, buildSupplierStatusLookup, buildAlayhamOrderPath, classifyAlayhamApiErrorCode, istanbulDayKey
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

test("unknown API order rejection requires an explicit manual-review option", () => {
  const reservedWallet = { ...wallet(), reservedBalances: { TRY: 120 } };
  const unknownApiOrder = order({ supplierStatus: "unknown" });

  assert.throws(() => planOrderSettlement(unknownApiOrder, reservedWallet, "completed", { allowUnknownApiRejection: true }), /confirmed supplier acceptance/);
  assert.throws(() => planOrderSettlement(unknownApiOrder, reservedWallet, "rejected"), /confirmed supplier rejection/);
  assert.throws(() => planOrderSettlement(unknownApiOrder, reservedWallet, "rejected", { adminOverride: true }), /confirmed supplier rejection/);

  const result = planOrderSettlement(unknownApiOrder, reservedWallet, "rejected", { allowUnknownApiRejection: true });
  assert.equal(result.walletPatch.balances.TRY, 1000);
  assert.equal(result.walletPatch.reservedBalances.TRY, 0);
  assert.equal(result.reservationStatus, "released");
  assert.equal(result.createLedger, false);
  assert.equal(result.capturedAmount, 0);
});

test("explicit unknown-result rejection cannot override supplier acceptance or another fulfillment", () => {
  const reservedWallet = { ...wallet(), reservedBalances: { TRY: 120 } };
  assert.throws(() => planOrderSettlement(order({ supplierStatus: "accept" }), reservedWallet, "rejected", { allowUnknownApiRejection: true }), /confirmed supplier rejection/);
  assert.doesNotThrow(() => planOrderSettlement(order({ fulfillment: "manual", supplierStatus: "unknown" }), reservedWallet, "rejected", { allowUnknownApiRejection: true }));
});

test("unknown API rejection remains protected against terminal repeats and wallet mismatches", () => {
  const reservedWallet = { ...wallet(), reservedBalances: { TRY: 120 } };
  const rejected = planOrderSettlement(order({ supplierStatus: "unknown" }), reservedWallet, "rejected", { allowUnknownApiRejection: true });
  assert.throws(() => planOrderSettlement(order({ supplierStatus: "unknown", status: "rejected", reservationStatus: rejected.reservationStatus }), wallet(), "rejected", { allowUnknownApiRejection: true }), /already terminal/);
  assert.throws(() => planOrderSettlement(order({ supplierStatus: "unknown" }), wallet(), "rejected", { allowUnknownApiRejection: true }), /مطابقة الحجز/);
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
  assert.equal(resolveSupplierPlayerId("1720501", { playerId: "12345" }), "1720501");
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


test("supplier playerId strips labels and accepts numeric IDs only", () => {
  assert.equal(resolveSupplierPlayerId("USER ID: 1720501"), "1720501");
  assert.equal(resolveSupplierPlayerId("USER_ID: 108493512"), "108493512");
  assert.equal(resolveSupplierPlayerId("PLAYER ID: 108493512"), "108493512");
  assert.equal(resolveSupplierPlayerId("playerId=1720501"), "1720501");
  assert.equal(resolveSupplierPlayerId("test"), "");
  assert.equal(resolveSupplierPlayerId("abc123_XY-9"), "");
  assert.equal(resolveSupplierPlayerId("", { playerId: "test" }), "");
  assert.equal(resolveSupplierPlayerId("", { player_id: "user-ABC_9" }), "");
  for (const invalid of ["", "   ", "x".repeat(501), "bad\nvalue"]) {
    assert.equal(resolveSupplierPlayerId(invalid), "");
  }
  assert.equal(resolveSupplierPlayerId("playerId: 1720501 | server: EU", { playerId: "1720501" }), "1720501");
});

test("all supported supplier ID parameter aliases normalize to one canonical playerId", () => {
  const aliases = ["playerId", "player_id", "PLAYER-ID", "userId", "USER_ID", "uid", "الايدي", "الاي دي", "معرف اللاعب", "رقم اللاعب", "معرف المستخدم", "رقم المستخدم"];
  for (const [index, key] of aliases.entries()) {
    const path = buildAlayhamOrderPath(
      "product-" + index,
      1,
      "",
      { [key]: "93101098" },
      "550e8400-e29b-41d4-a716-446655440010"
    );
    const query = new URL(path, "https://supplier.invalid").searchParams;
    assert.equal(query.get("playerId"), "93101098", key);
    assert.equal([...query.keys()].filter(name => name.toLowerCase() === "playerid").length, 1, key);
    if (key !== "playerId") assert.equal(query.has(key), false, key + " must not be duplicated under its source alias");
  }
});

test("documented AlayhamCell order path includes only required player ID", () => {
  const path = buildAlayhamOrderPath("364", 1, "", { serverId: "srv 1" }, "550e8400-e29b-41d4-a716-446655440000");
  const url = new URL(path, "https://supplier.invalid");
  assert.equal(url.pathname, "/client/api/newOrder/364/params");
  assert.equal(url.searchParams.get("qty"), "1");
  assert.equal(url.searchParams.get("order_uuid"), "550e8400-e29b-41d4-a716-446655440000");
  assert.equal(url.searchParams.get("serverId"), "srv 1");
  assert.equal(url.searchParams.has("playerId"), false);
});

test("documented AlayhamCell playerId is sent when supplied and never duplicated", () => {
  const path = buildAlayhamOrderPath("365", 2, "", { playerId: "12345", zone: "EU" }, "550e8400-e29b-41d4-a716-446655440001");
  const query = new URL(path, "https://supplier.invalid").searchParams;
  assert.equal(query.get("playerId"), "12345");
  assert.equal(query.get("zone"), "EU");
  assert.equal([...query.keys()].filter(key => key.toLowerCase() === "playerid").length, 1);
});

test("AlayhamCell order preserves playerId when display target contains a labelled parameter list", () => {
  const path = buildAlayhamOrderPath(
    "JUNKO_PRODUCT",
    1315000,
    "playerId: 141714",
    { playerId: "141714" },
    "550e8400-e29b-41d4-a716-446655440099"
  );
  const query = new URL(path, "https://supplier.invalid").searchParams;
  assert.equal(query.get("qty"), "1315000");
  assert.equal(query.get("playerId"), "141714");
  assert.equal(query.get("order_uuid"), "550e8400-e29b-41d4-a716-446655440099");
  assert.equal([...query.keys()].filter(key => key.toLowerCase() === "playerid").length, 1);
});

test("documented AlayhamCell API error codes distinguish rejection, retry wait, and ambiguity", () => {
  for (const code of ["100", "105", "106", "107", "108", "109", "110", "112", "113", "120", "121", "122", "123", "130"]) {
    assert.equal(classifyAlayhamApiErrorCode(code), "reject", "code " + code);
  }
  assert.equal(classifyAlayhamApiErrorCode("111"), "wait");
  assert.equal(classifyAlayhamApiErrorCode("114"), "unknown");
  assert.equal(classifyAlayhamApiErrorCode("500"), "unknown");
  assert.equal(classifyAlayhamApiErrorCode("unrecognized"), "unknown");
});

test("AlayhamCell playerId example is a numeric placeholder, not text", () => {
  const path = buildAlayhamOrderPath("364", 1, "", { playerId: "1720501" }, "550e8400-e29b-41d4-a716-446655440002");
  const query = new URL(path, "https://supplier.invalid").searchParams;
  assert.equal(query.get("playerId"), "1720501");
  assert.equal(query.get("order_uuid"), "550e8400-e29b-41d4-a716-446655440002");
  assert.equal(resolveSupplierPlayerId("test"), "");
});

test("supplier replay_api response is extracted from the matching order", () => {
  const payload = { status: "OK", data: [{ order_id: "ID_supplier", status: "accept", replay_api: [{ replay: ["erg3eg"] }] }] };
  assert.deepEqual(extractSupplierReplay(payload, "internal-uuid"), ["erg3eg"]);
  assert.deepEqual(extractSupplierReplay({ data: [{ order_uuid: "other", replay_api: [{ replay: ["wrong"] }] }, { order_uuid: "wanted", replay_api: [{ replay: ["right"] }] }] }, "wanted"), ["right"]);
});

test("supplier replay_api never guesses between unmatched orders and bounds returned values", () => {
  assert.deepEqual(extractSupplierReplay({ data: [{ order_id: "one", replay_api: [{ replay: ["one"] }] }, { order_id: "two", replay_api: [{ replay: ["two"] }] }] }, "missing"), []);
  assert.deepEqual(extractSupplierReplay({ replay_api: null }, "wanted"), []);
  assert.deepEqual(extractSupplierReplay({ replay_api: [{ replay: ["  code  ", "x".repeat(600), "code"] }] }, "wanted"), ["code", "x".repeat(500)]);
});

test("supplier replay_api is persisted with supplier status transition", () => {
  const result = planSupplierStatusTransition(order(), { ...wallet(), reservedBalances: { TRY: 120 } }, "accept", "", { customerMessage: "accepted", reply: ["erg3eg"] });
  assert.deepEqual(result.orderPatch.supplierReply, ["erg3eg"]);
});


test("wallet reservation rejects even a sub-micro underfunded balance", () => {
  const underfunded = { walletType: "prepaid", balances: { TRY: 1 }, reservedBalances: { TRY: 0 } };
  assert.throws(() => planWalletReservation(underfunded, "TRY", 1.0000001), /رصيدك المتاح غير كافٍ/);
});

test("wallet reservation preserves decimal totals without a tolerance allowance", () => {
  const result = planWalletReservation(
    { walletType: "prepaid", balances: { TRY: 1000 }, reservedBalances: { TRY: "547.73159" } },
    "TRY",
    0.0054773159
  );
  assert.ok(result.reservedBalances.TRY >= 547.7370673159);
});


test("wallet reservation rejects a shortfall smaller than one supplier decimal unit", () => {
  const exactCost = "547.73158678800005";
  const almostEnough = "547.73158678800004";
  const customerWallet = {
    walletType: "prepaid",
    balances: { TRY: almostEnough, USD: 0, SYP: 0 },
    reservedBalances: { TRY: 0, USD: 0, SYP: 0 },
    debts: { TRY: 0, USD: 0, SYP: 0 }
  };
  assert.throws(() => planWalletReservation(customerWallet, "TRY", exactCost), /رصيدك المتاح/);
});

test("wallet reservation and settlement preserve the conservative amount for the exact supplier decimal", async () => {
  const exactCost = "547.73158678800005";
  const reservation = planWalletReservation(wallet(), "TRY", exactCost);
  const { decimalCompare } = await import("../shared/decimal-math.mjs");
  assert.ok(decimalCompare(reservation.reservedBalances.TRY, exactCost) >= 0);
  const heldWallet = { ...wallet(), reservedBalances: reservation.reservedBalances };
  const settled = planOrderSettlement(order({
    amount: reservation.reservedBalances.TRY,
    reservedAmount: reservation.reservedBalances.TRY,
    supplierStatus: "accept"
  }), heldWallet, "completed");
  assert.equal(settled.walletPatch.reservedBalances.TRY, 0);
  assert.ok(settled.walletPatch.balances.TRY < 1000);
});
