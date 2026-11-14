import type { AutocompleteOption } from '@/components/autocomplete-select';

interface ProductSearchItem {
  id?: unknown;
  defaultName?: unknown;
  internalCode?: unknown;
  manufacturerPartNumber?: unknown;
  brand?: unknown;
}

export function mapRfqProductSearchResponse(
  value: unknown,
): AutocompleteOption[] {
  const items = (value as { items?: ProductSearchItem[] })?.items ?? [];
  return items
    .map((item) => {
      const value = String(item.id ?? '');
      const label = String(item.defaultName ?? '');
      const secondary = [
        item.internalCode,
        item.manufacturerPartNumber,
        item.brand,
      ]
        .filter((part) => typeof part === 'string' && part.trim())
        .join(' · ');
      return { value, label, secondary: secondary || undefined };
    })
    .filter((item) => item.value && item.label);
}

export function applyRfqProductSelection(option: AutocompleteOption): {
  productId: string;
  requestedText: string;
} {
  return {
    productId: option.value,
    requestedText: option.label,
  };
}
