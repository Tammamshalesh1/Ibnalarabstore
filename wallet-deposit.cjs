const DEFAULT_WALLET_DEPOSIT_RATES = Object.freeze({
  usdFrom: 164,
  usdToTry: 8190,
  sypFrom: 30000,
  sypToTry: 9080,
  targetCurrency: "TRY"
});

class WalletDepositError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.name = "WalletDepositError";
    this.statusCode = statusCode;
  }
}

function normalizeWalletDepositRates(data = {}) {
  return {
    usdFrom: Number(data.usdFrom ?? DEFAULT_WALLET_DEPOSIT_RATES.usdFrom),
    usdToTry: Number(data.usdToTry ?? DEFAULT_WALLET_DEPOSIT_RATES.usdToTry),
    sypFrom: Number(data.sypFrom ?? DEFAULT_WALLET_DEPOSIT_RATES.sypFrom),
    sypToTry: Number(data.sypToTry ?? DEFAULT_WALLET_DEPOSIT_RATES.sypToTry),
    targetCurrency: "TRY"
  };
}

module.exports = {
  DEFAULT_WALLET_DEPOSIT_RATES,
  normalizeWalletDepositRates
};
