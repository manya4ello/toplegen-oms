import type { ReferenceBootstrap } from './references.types';

export const DEFAULT_REFERENCE_BOOTSTRAP: ReferenceBootstrap = {
  currencies: [
    { code: 'USD', name: 'US Dollar', symbol: '$' },
    { code: 'EUR', name: 'Euro', symbol: 'EUR' },
    { code: 'ILS', name: 'Israeli Shekel', symbol: 'NIS' },
  ],
  unitsOfMeasure: ['pcs', 'set', 'box', 'kg'],
  brands: ['Makita', 'Bosch', 'Milwaukee', 'Northstar Private Label'],
  manufacturers: ['Makita', 'Bosch', 'Milwaukee', 'Northstar Tools GmbH'],
  categories: [
    { id: 'ca000001-0000-0000-0000-000000000001', code: 'TOOLS', name: 'Tools', parentId: null },
    {
      id: 'ca000002-0000-0000-0000-000000000001',
      code: 'POWER_TOOLS',
      name: 'Power Tools',
      parentId: 'ca000001-0000-0000-0000-000000000001',
    },
    {
      id: 'ca000003-0000-0000-0000-000000000001',
      code: 'ACCESSORIES',
      name: 'Accessories',
      parentId: 'ca000001-0000-0000-0000-000000000001',
    },
    {
      id: 'ca000004-0000-0000-0000-000000000001',
      code: 'CONSUMABLES',
      name: 'Consumables',
      parentId: null,
    },
  ],
};

export function cloneDefaultReferenceBootstrap(): ReferenceBootstrap {
  return structuredClone(DEFAULT_REFERENCE_BOOTSTRAP);
}
