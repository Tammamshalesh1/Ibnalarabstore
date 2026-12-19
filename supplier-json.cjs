"use strict";

// Preserve JSON numeric lexemes for supplier price fields before JSON.parse()
// converts them to IEEE-754 Number values. Existing quoted strings are untouched.
function parseSupplierJson(bodyText) {
  if (typeof bodyText !== "string") throw new TypeError("Supplier response must be text.");
  const losslessPriceText = bodyText.replace(
    /("(?:price|supplierPrice|supplier_price)"\\s*:\\s*)(-?(?:0|[1-9]\\d*)(?:\\.\\d+)?(?:[eE][+-]?\\d+)?)(?=\\s*[,}])/g,
    (_match, prefix, numericLexeme) => prefix + JSON.stringify(numericLexeme)
  );
  return JSON.parse(losslessPriceText);
}

module.exports = { parseSupplierJson };
