"use strict";

// Supplier balances remain decimal strings so no IEEE-754 conversion can
// make an underfunded supplier account appear sufficient.
function parseBalanceAmount(value) {
  if (typeof value === "number") {
    return Number.isFinite(value) && value >= 0 ? value.toString() : null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const normalized = trimmed.includes(".") ? trimmed.replace(/,/g, "") : trimmed.replace(",", ".");
    const match = normalized.match(/^(\d+(?:\.\d+)?)/);
    if (!match) return null;
    const amount = match[1];
    return Number.isFinite(Number(amount)) && Number(amount) >= 0 ? amount : null;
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
    "balance", "availablebalance", "accountbalance", "currentbalance", "mainbalance"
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
    for (const child of Object.values(value)) if (child && typeof child === "object") queue.push(child);
  }
  return null;
}

function extractAlayhamAccountName(profile) {
  const queue = [profile];
  const seen = new Set();
  const nameKeys = new Set([
    "name", "username", "fullname", "displayname", "clientname", "accountname",
    "userfullname", "customername", "membername", "accountusername", "clientusername"
  ]);
  const identityKeys = new Set(["user", "account", "client", "login", "loginname", "handle", "nickname"]);
  const profiles = [];
  while (queue.length) {
    const value = queue.shift();
    if (!value || typeof value !== "object" || Array.isArray(value) || seen.has(value)) continue;
    seen.add(value);
    profiles.push(value);
    for (const child of Object.values(value)) {
      if (child && typeof child === "object") queue.push(child);
    }
  }
  // Prefer explicit account/name fields anywhere in the response before using
  // scalar identity aliases such as "user" or "account".
  for (const profilePart of profiles) {
    for (const [key, child] of Object.entries(profilePart)) {
      const normalizedKey = key.replace(/[^a-z0-9]/gi, "").toLowerCase();
      if (nameKeys.has(normalizedKey) && typeof child === "string" && child.trim()) {
        return child.trim().slice(0, 160);
      }
    }
  }
  for (const profilePart of profiles) {
    for (const [key, child] of Object.entries(profilePart)) {
      const normalizedKey = key.replace(/[^a-z0-9]/gi, "").toLowerCase();
      if (identityKeys.has(normalizedKey) && typeof child === "string" && child.trim()) {
        return child.trim().slice(0, 160);
      }
    }
  }
  return null;
}

module.exports = { extractAlayhamBalance, extractAlayhamAccountName };
