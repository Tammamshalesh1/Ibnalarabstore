"use strict";

// Test-only GitHub Contents API fixture for the JSON-only order integration test.
// It intercepts only the approved catalog read; all other network requests pass through.
const originalFetch = globalThis.fetch;

const approvedCatalog = {
  schemaVersion: 1,
  provider: "alayhamcell",
  updatedAt: "2026-12-20T00:00:00.000Z",
  pricing: { mode: "global", globalProfitPercent: 20 },
  products: [
    {
      id: "emulator-only-product", providerProductId: "emulator-only-product",
      name: "Integration test service", nameAr: "", category: "Integration tests",
      storeCategory: "Integration tests", supplierPrice: 400, currency: "TRY",
      customerPrice: 600, profitPercent: 50, available: true, productType: "package",
      parentId: "", params: [], qtyValues: [1, 2]
    },
    {
      id: "eight-percent-product", providerProductId: "eight-percent-product",
      name: "Eight percent test service", nameAr: "", category: "Integration tests",
      storeCategory: "Integration tests", supplierPrice: 100, currency: "TRY",
      customerPrice: 110, profitPercent: 10, available: true, productType: "package",
      parentId: "", params: [], qtyValues: [1, 2]
    },
    {
      id: "precision-product", providerProductId: "precision-product",
      name: "Precision test service", nameAr: "", category: "Integration tests",
      storeCategory: "Integration tests", supplierPrice: "0.005480015116780001", currency: "TRY",
      customerPrice: 0.006028016628458001, profitPercent: 10, available: true, productType: "package",
      parentId: "", params: [], qtyValues: { min: 1, max: 100000 }
    },
    {
      id: "underfunded-product", providerProductId: "underfunded-product",
      name: "Underfunded test service", nameAr: "", category: "Integration tests",
      storeCategory: "Integration tests", supplierPrice: 400, currency: "TRY",
      customerPrice: 600, profitPercent: 50, available: true, productType: "package",
      parentId: "", params: [], qtyValues: [1, 2]
    },
    {
      id: "numeric-player-id-product", providerProductId: "numeric-player-id-product",
      name: "Numeric player ID test service", nameAr: "", category: "Integration tests",
      storeCategory: "Integration tests", supplierPrice: 400, currency: "TRY",
      customerPrice: 600, profitPercent: 50, available: true, productType: "package",
      parentId: "", params: ["playerId"], qtyValues: [1, 2]
    },
    {
      id: "decimal-amount-product", providerProductId: "decimal-amount-product",
      name: "Decimal denomination test service", nameAr: "", category: "Integration tests",
      storeCategory: "Integration tests", supplierPrice: "0.43017", currency: "TRY",
      customerPrice: 0.516204, profitPercent: 20, available: true, productType: "specificpackage",
      parentId: "", params: [], qtyValues: [1.92, 2.88, 500]
    }
  ]
};

let yaahlanSettingsContent = null;
let yaahlanSettingsSha = "test-yaahlan-settings-sha";

globalThis.fetch = async (input, init = {}) => {
  const url = typeof input === "string" ? input : String(input?.url || input);
  if (url.startsWith("https://api.github.com/repos/Tammamshalesh1/Ibnalarabstore/contents/data/ibnalarab-catalog/yaahlan-service.json")) {
    if (String(init.method || "GET").toUpperCase() === "PUT") {
      const request = JSON.parse(String(init.body || "{}"));
      yaahlanSettingsContent = String(request.content || "");
      yaahlanSettingsSha = "test-yaahlan-settings-saved-sha";
      return new Response(JSON.stringify({
        content: { sha: yaahlanSettingsSha, encoding: "base64", content: yaahlanSettingsContent }
      }), {
        status: 200,
        headers: { "content-type": "application/json" }
      });
    }
    if (yaahlanSettingsContent !== null) {
      return new Response(JSON.stringify({
        sha: yaahlanSettingsSha,
        encoding: "base64",
        content: yaahlanSettingsContent
      }), {
        status: 200,
        headers: { "content-type": "application/json" }
      });
    }
    return new Response(JSON.stringify({ message: "Not Found" }), {
      status: 404,
      headers: { "content-type": "application/json" }
    });
  }
  if (url.startsWith("https://api.github.com/repos/Tammamshalesh1/Ibnalarabstore/contents/data/alayham-catalog/approved-products.json")) {
    const payload = {
      sha: "test-approved-catalog-sha",
      encoding: "base64",
      content: Buffer.from(JSON.stringify(approvedCatalog), "utf8").toString("base64")
    };
    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: { "content-type": "application/json" }
    });
  }
  return originalFetch(input, init);
};
