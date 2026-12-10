export interface WalletRecord {
  walletType?: "prepaid" | "postpaid";
  balances?: Record<string, number>;
  reservedBalances?: Record<string, number>;
  debts?: Record<string, number>;
  creditLimit?: number;
  creditLimitCurrency?: string;
}
export interface OrderRecord {
  id?: string;
  status?: string;
  fulfillment?: string;
  supplierStatus?: string;
  reservationStatus?: string;
  reservedAmount?: number;
  amount?: number;
  currency?: string;
}
export function planWalletReservation(wallet: WalletRecord, currency: string, amount: number): { balances: Record<string, number>; reservedBalances: Record<string, number>; debts: Record<string, number> };
export function normalizeSupplierStatus(status: unknown): "accept" | "reject" | "wait" | "unknown";
export function normalizeSupplierResponseStatus(payload: unknown, orderUuid: string): "accept" | "reject" | "wait" | "unknown";
export function planSupplierStatusTransition(order: OrderRecord | null, wallet: WalletRecord | null, supplierStatus: unknown, lockActiveOrderId: string, detail?: string): { missing?: boolean; noOp?: boolean; terminal?: boolean; status?: string; orderPatch?: Record<string, unknown>; walletPatch?: Record<string, unknown> | null; releaseLock?: boolean; notify?: boolean; released?: boolean };
export function planOrderSettlement(order: OrderRecord, wallet: WalletRecord, targetStatus: "completed" | "rejected", options?: { adminOverride?: boolean }): { walletPatch: { balances: Record<string, number>; debts: Record<string, number>; reservedBalances: Record<string, number> } | null; reservationStatus: string; createLedger: boolean; capturedAmount: number };
export function shouldDispatchSupplierOrder(prepared: { existing?: boolean } | null): boolean;
