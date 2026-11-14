export interface ReferenceCurrency {
  code: string;
  name: string;
  symbol: string;
}

export interface ReferenceCategory {
  id: string;
  code: string;
  name: string;
  parentId: string | null;
}

export interface ReferenceBootstrap {
  currencies: ReferenceCurrency[];
  unitsOfMeasure: string[];
  brands: string[];
  manufacturers: string[];
  categories: ReferenceCategory[];
}

export interface ReferenceWorkspace {
  bootstrap: ReferenceBootstrap;
  summary: {
    currencies: number;
    unitsOfMeasure: number;
    brands: number;
    manufacturers: number;
    categories: number;
  };
}

export interface UpsertReferenceCurrencyRequest {
  code: string;
  name: string;
  symbol: string;
}

export interface UpsertReferenceValueRequest {
  value: string;
  previousValue?: string;
}

export interface UpsertReferenceCategoryRequest {
  id?: string;
  code: string;
  name: string;
  parentId?: string | null;
}
