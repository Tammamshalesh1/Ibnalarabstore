"use strict";

// Preserve JSON numeric lexemes for supplier price and balance fields before
// JSON.parse() converts them to IEEE-754 Number values.
function parseSupplierJson(bodyText) {
  if (typeof bodyText !== "string") throw new TypeError("Supplier response must be text.");
  const losslessDecimalText = bodyText.replace(
    /("(?:price|supplierPrice|supplier_price|balance|availableBalance|available_balance|accountBalance|account_balance|currentBalance|current_balance|mainBalance|main_balance)"\\s*:\\s*)(-?(?:0|[1-9]\\d*)(?:\\.\\d+)?(?:[eE][+-]?\\d+)?)(?=\\s*[,}])/g,
    (_match, prefix, numericLexeme) => prefix + JSON.stringify(numericLexeme)
  );
  return JSON.parse(losslessDecimalText);
}

module.exports = { parseSupplierJson };
