import type { CompanyWorkspace } from './companies.types';

export const DEFAULT_COMPANIES: CompanyWorkspace[] = [
  {
    company: {
      id: 'aa000001-0000-0000-0000-000000000001',
      legalName: 'Atlas Industrial Supply Ltd',
      displayName: 'Atlas Industrial',
      countryCode: 'IL',
      taxId: '514223198',
      isActive: true,
      roles: ['customer', 'dealer'],
      manager: 'Irina Volkova',
      managerUserId: null,
      city: 'Haifa',
      notes: 'Key dealer account for north region projects.',
      creditLimit: '50000.00',
      creditLimitCurrency: 'ILS',
      defaultPaymentTerms: '30% advance / 70% before dispatch',
      defaultIncoterm: 'EXW Haifa',
      bankAccounts: [
        {
          bankName: 'Bank Hapoalim',
          accountName: 'Atlas Industrial Supply Ltd',
          currencyCode: 'ILS',
          iban: 'IL620108000000099887766',
        },
      ],
      addresses: [
        {
          addressType: 'legal',
          line1: '12 HaNamal Street',
          city: 'Haifa',
          countryCode: 'IL',
        },
      ],
    },
    contacts: [
      {
        id: 'cc000001-0000-0000-0000-000000000001',
        companyId: 'aa000001-0000-0000-0000-000000000001',
        fullName: 'Irina Volkova',
        email: 'irina@atlas.example',
        phone: '+972-54-100-2000',
        positionTitle: 'Procurement Lead',
        isPrimary: true,
      },
      {
        id: 'cc000002-0000-0000-0000-000000000001',
        companyId: 'aa000001-0000-0000-0000-000000000001',
        fullName: 'Dmitry Cohen',
        email: 'finance@atlas.example',
        phone: '+972-54-100-2001',
        positionTitle: 'Accountant',
        isPrimary: false,
      },
    ],
    salesContext: {
      activeRfqs: 4,
      openQuotations: 2,
      openSalesOrders: 3,
    },
    procurementContext: {
      supplierOffersPending: 1,
      activePurchaseOrders: 0,
    },
    balances: {
      receivables: 'ILS 184,500',
      payables: 'ILS 0',
    },
  },
  {
    company: {
      id: 'aa000002-0000-0000-0000-000000000001',
      legalName: 'Rhine Tools GmbH',
      displayName: 'Rhine Tools',
      countryCode: 'DE',
      taxId: 'DE328771144',
      isActive: true,
      roles: ['supplier'],
      manager: 'Oleg Marin',
      managerUserId: null,
      city: 'Stuttgart',
      notes: 'Primary supplier for branded power tools and accessories.',
      creditLimit: null,
      creditLimitCurrency: null,
      defaultPaymentTerms: '50% advance / 50% before dispatch',
      defaultIncoterm: 'FCA Istanbul',
      bankAccounts: [
        {
          bankName: 'Deutsche Bank',
          accountName: 'Rhine Tools GmbH',
          currencyCode: 'EUR',
          iban: 'DE75500105175407324931',
        },
      ],
      addresses: [
        {
          addressType: 'warehouse',
          line1: '41 Imtech Park',
          city: 'Stuttgart',
          countryCode: 'DE',
        },
      ],
    },
    contacts: [
      {
        id: 'cc000003-0000-0000-0000-000000000001',
        companyId: 'aa000002-0000-0000-0000-000000000001',
        fullName: 'Laura Weiss',
        email: 'sales@rhine.example',
        phone: '+49-711-555-200',
        positionTitle: 'Export Sales Manager',
        isPrimary: true,
      },
    ],
    salesContext: {
      activeRfqs: 0,
      openQuotations: 0,
      openSalesOrders: 0,
    },
    procurementContext: {
      supplierOffersPending: 3,
      activePurchaseOrders: 5,
    },
    balances: {
      receivables: 'EUR 0',
      payables: 'EUR 92,300',
    },
  },
  {
    company: {
      id: 'aa000003-0000-0000-0000-000000000001',
      legalName: 'Harbor Contracting Group LLC',
      displayName: 'Harbor Contracting',
      countryCode: 'IL',
      taxId: '516662201',
      isActive: true,
      roles: ['customer', 'supplier', 'affiliate'],
      manager: 'Nina Azarov',
      managerUserId: null,
      city: 'Tel Aviv',
      notes: 'Dual-role entity. Receivable and payable must remain separate.',
      creditLimit: null,
      creditLimitCurrency: null,
      defaultPaymentTerms: null,
      defaultIncoterm: null,
      bankAccounts: [
        {
          bankName: 'Bank Leumi',
          accountName: 'Harbor Contracting Group LLC',
          currencyCode: 'USD',
          iban: 'IL110108000000055443322',
        },
      ],
      addresses: [
        {
          addressType: 'legal',
          line1: '88 Begin Road',
          city: 'Tel Aviv',
          countryCode: 'IL',
        },
      ],
    },
    contacts: [
      {
        id: 'cc000004-0000-0000-0000-000000000001',
        companyId: 'aa000003-0000-0000-0000-000000000001',
        fullName: 'Nina Azarov',
        email: 'nina@harbor-contracting.example',
        phone: '+972-54-100-3000',
        positionTitle: 'Commercial Director',
        isPrimary: true,
      },
      {
        id: 'cc000005-0000-0000-0000-000000000001',
        companyId: 'aa000003-0000-0000-0000-000000000001',
        fullName: 'Yossi Bar',
        email: 'logistics@harbor-contracting.example',
        phone: '+972-54-100-3001',
        positionTitle: 'Logistics Coordinator',
        isPrimary: false,
      },
    ],
    salesContext: {
      activeRfqs: 2,
      openQuotations: 1,
      openSalesOrders: 2,
    },
    procurementContext: {
      supplierOffersPending: 2,
      activePurchaseOrders: 1,
    },
    balances: {
      receivables: 'USD 27,800',
      payables: 'USD 14,200',
    },
  },
];

export function cloneDefaultCompanies(): CompanyWorkspace[] {
  return structuredClone(DEFAULT_COMPANIES);
}
