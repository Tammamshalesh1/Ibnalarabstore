export interface PricingProfile {
  customMarkupPercent?: number;
  customServiceMarkupPercents?: Record<string, number>;
  customPrices?: Record<string, number>;
}
export interface PricingService {
  id?: string;
  provider?: string;
  price: number;
  supplierPrice?: number | string;
  packageQuantity?: number;
  allowCustomAmount?: boolean;
  serviceFee?: number;
  minimumOrderAmount?: number;
}
export function roundPrice(value: number): number;
export function resolveUserMarkup(profile: PricingProfile | null | undefined, serviceId: string): {
  hasPercentageMarkup: boolean;
  percent: number | null;
};
export function calculateServicePackagePrice(args: {
  service: PricingService;
  profile?: PricingProfile | null;
  serviceId?: string;
}): number;
export function calculateOrderPricing(args: {
  service: PricingService;
  profile?: PricingProfile | null;
  serviceId?: string;
  quantity?: number;
  requestedAmount?: number | null;
}): {
  packageQuantity: number;
  packagePrice: number;
  unitPrice: number;
  serviceFee: number;
  minimumOrderAmount: number;
  quantity: number;
  subtotal: number;
  total: number;
  hasPercentageMarkup: boolean;
  appliedMarkupPercent: number | null;
};
export function isValidCatalogSupplierPrice(value: unknown): boolean;
export function calculateCatalogPrice(supplierPrice: number, markupPercent: number): number;
