export interface OrderLifecycleWallet {
  balances?: Record<string, number>;
  debts?: Record<string, number>;
  reservedBalances?: Record<string, number>;
  walletType?: "prepaid" | "postpaid" | string;
  creditLimit?: number;
  creditLimitCurrency?: string;
}
export interface OrderLifecycleOrder {
  status?: string;
  fulfillment?: string;
  reservationStatus?: string;
  supplierStatus?: string;
  currency: string;
  amount: number;
  reservedAmount?: number;
}
export interface OrderSettlementOptions {
  allowUnknownApiRejection?: boolean;
}
export interface OrderSettlementResult {
  walletPatch: {
    balances: Record<string, number>;
    debts: Record<string, number>;
    reservedBalances: Record<string, number>;
  } | null;
  reservationStatus: string;
  createLedger: boolean;
  capturedAmount: number;
}
export function planOrderSettlement(
  order: OrderLifecycleOrder,
  wallet: OrderLifecycleWallet | Record<string, unknown>,
  targetStatus: "completed" | "rejected",
  options?: OrderSettlementOptions
): OrderSettlementResult;
