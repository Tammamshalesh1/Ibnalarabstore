"use strict";

function parseBalanceAmount(value) {
  if (typeof value === "number") {
    return Number.isFinite(value) && value >= 0 ? value : null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const normalized = trimmed.includes(".")
      ? trimmed.replace(/,/g, "")
      : trimmed.replace(",", ".");
    const match = normalized.match(/^-?\d+(?:\.\d+)?/);
    if (!match) return null;
    const amount = Number(match[0]);
    return Number.isFinite(amount) && amount >= 0 ? amount : null;
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const key of ["amount", "value", "available", "current", "total"]) {
      if (Object.prototype.hasOwnProperty.call(value, key)) {
        const amount = parseBalanceAmount(value[key]);
        if (amount !== null) return amount;
      }
    }
  }
  return null;
}

function extractAlayhamBalance(profile) {
  const queue = [profile];
  const seen = new Set();
  const balanceKeys = new Set([
    "balance", "availablebalance", "available_balance",
    "accountbalance", "account_balance", "currentbalance",
    "current_balance", "mainbalance", "main_balance"
  ]);
  while (queue.length) {
    const value = queue.shift();
    if (!value || typeof value !== "object" || seen.has(value)) continue;
    seen.add(value);
    for (const [key, child] of Object.entries(value)) {
      const normalizedKey = key.replace(/[^a-z0-9]/gi, "").toLowerCase();
      if (balanceKeys.has(normalizedKey)) {
        const amount = parseBalanceAmount(child);
        if (amount !== null) return amount;
      }
    }
    for (const child of Object.values(value)) {
      if (child && typeof child === "object") queue.push(child);
    }
  }
  return null;
}

module.exports = { extractAlayhamBalance };
