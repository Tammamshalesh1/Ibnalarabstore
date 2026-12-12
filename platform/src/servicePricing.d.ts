export interface PricingService {
  id?: string;
  provider?: string;
  price?: number;
  currency?: string;
  supplierCurrency?: string;
  supplierPrice?: string | number;
  allowCustomAmount?: boolean;
}
export interface PricingProfile {
  customPrices?: Record<string, number>;
  customMarkupPercent?: number;
  customServiceMarkupPercents?: Record<string, number>;
}
export function getUserMarkupBasePrice(service: PricingService): number;
export function calculateUserServicePrice(
  service: PricingService,
  profile?: PricingProfile | null,
  amountOverride?: number
): number;
