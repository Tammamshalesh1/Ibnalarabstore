type WalletAmountMap = Record<string, unknown>;
type WalletLike = {
  accountDeleted?: boolean;
  balances?: WalletAmountMap;
  reservedBalances?: WalletAmountMap;
};

const currencies = ["TRY", "USD", "SYP"] as const;

function finiteAmount(value: unknown): number {
  const amount = Number(value ?? 0);
  return Number.isFinite(amount) ? amount : 0;
}

export function calculateAvailableWalletAmounts(wallet: WalletLike = {}): Record<(typeof currencies)[number], number> {
  const result: Record<(typeof currencies)[number], number> = { TRY: 0, USD: 0, SYP: 0 };
  if (wallet.accountDeleted === true) return result;
  for (const currency of currencies) {
    const balance = finiteAmount(wallet.balances?.[currency]);
    const reserved = Math.max(0, finiteAmount(wallet.reservedBalances?.[currency]));
    result[currency] = Math.max(0, balance - reserved);
  }
  return result;
}
