const currencies = ["TRY", "USD", "SYP"];

function finiteAmount(value) {
  const amount = Number(value ?? 0);
  return Number.isFinite(amount) ? amount : 0;
}

function availableWalletAmounts(wallet = {}) {
  const result = { TRY: 0, USD: 0, SYP: 0 };
  if (wallet.accountDeleted === true) return result;
  for (const currency of currencies) {
    const balance = finiteAmount(wallet.balances?.[currency]);
    const reserved = Math.max(0, finiteAmount(wallet.reservedBalances?.[currency]));
    result[currency] = Math.max(0, balance - reserved);
  }
  return result;
}

module.exports = { availableWalletAmounts };
