import type { SupplierPriceSchedule } from '../procurement/supplier-price-tiers';
export interface ProductIdentifier {
  type: string;
  value: string;
  isPrimary: boolean;
  companyScope?: string;
}

export interface SupplierProductLink {
  effectiveFrom?: string | null;
  effectiveUntil?: string | null;
  priceSchedule?: SupplierPriceSchedule | null;
  reviewedPriceTarget?: { id: string; updatedAt: string; lastKnownPrice: string | null; currencyCode: string | null };
  supplierCompanyId: string;
  supplierCompanyName: string;
  supplierProductCode: string;
  moq: number;
  qtyMultiple: number;
  leadTimeDays: number;
  preferred: boolean;
  lastKnownPrice: string;
}

export type ProductLifecycleStatus = 'candidate' | 'active' | 'verified' | 'discontinued';

export interface ProductListItem {
  id: string;
  internalCode: string;
  defaultName: string;
  manufacturerPartNumber: string | null;
  brand: string;
  manufacturer: string;
  category: string;
  baseUom: string;
  lifecycleStatus: ProductLifecycleStatus;
  completenessScore: number;
  costPrice: string | null;
  costCurrencyCode: string | null;
  msrpPrice: string | null;
  msrpCurrencyCode: string | null;
  isActive: boolean;
  /**
   * Each unit of this product carries its own serial number, and/or it
   * arrives in identified batches (FEAT-041). Both may only change while the
   * product holds no stock anywhere — see `updateProduct`.
   */
  tracksSerial: boolean;
  tracksBatch: boolean;
  identifiers: ProductIdentifier[];
  supplierLinksCount: number;
}

export interface ProductWorkspace {
  product: ProductListItem & {
    description: string;
    packaging: {
      packageName: string;
      unitQty: number;
      minOrderQty: number;
      qtyMultiple: number;
    }[];
  };
  supplierLinks: SupplierProductLink[];
  availability: {
    onHand: number | null;
    reserved: number | null;
    available: number | null;
    quarantine?: number | null;
    identities?: Array<{serialNumber:string|null; batchNumber:string|null; onHand:number; reserved:number; available:number; quarantine:number}> | null;
  };
  procurementContext: {
    activeRfqs: number;
    openPurchaseOrders: number | null;
    pendingSupplierOffers: number;
  };
}

export interface UpsertProductRequest {
  internalCode: string;
  defaultName: string;
  description?: string;
  brand: string;
  manufacturer: string;
  category: string;
  baseUom: string;
  isActive: boolean;
  /** Omitted leaves the current setting alone. */
  tracksSerial?: boolean;
  tracksBatch?: boolean;
}

/** Canonical PATCH fields; omission preserves the current value. */
export type UpdateProductRequest = Partial<Omit<UpsertProductRequest, 'description'>> & {
  description?: string | null;
};

export interface UpsertSupplierProductLinkRequest {
  effectiveFrom?: string | null;
  effectiveUntil?: string | null;
  priceSchedule?: SupplierPriceSchedule | null;
  supplierCompanyId: string;
  supplierProductCode: string;
  moq: number;
  qtyMultiple: number;
  leadTimeDays: number;
  preferred: boolean;
  lastKnownPrice: string;
}
