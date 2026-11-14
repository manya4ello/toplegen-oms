export interface ScreenDef {
  path: string;           // e.g. '/app/rfqs'
  description: string;   // what lives here
  entityType?: string;   // 'rfq' | 'salesOrder' | 'purchaseOrder' | 'shipment' | 'company' | 'product'
  searchSupported: boolean; // has ?search= query param
  relatedActions: string[]; // action registry names relevant here
}

export const SCREEN_REGISTRY: ScreenDef[] = [
  { path: '/app', description: 'Dashboard — key metrics, open alerts, my work summary', searchSupported: false, relatedActions: [] },
  { path: '/app/my-work', description: 'My work — tasks requiring attention, overdue items', searchSupported: false, relatedActions: [] },
  { path: '/app/companies', description: 'CRM — clients, suppliers, dealers; company and contact management', entityType: 'company', searchSupported: true, relatedActions: ['company.create'] },
  { path: '/app/rfqs', description: 'RFQs — incoming client quote requests; list and details', entityType: 'rfq', searchSupported: true, relatedActions: ['rfq.create'] },
  { path: '/app/quotations', description: 'Quotations — commercial proposals (КП); create, send, revise', entityType: 'quotation', searchSupported: true, relatedActions: ['quotation.create'] },
  { path: '/app/sales-orders', description: 'Sales orders — confirmed orders from clients; fulfillment tracking', entityType: 'salesOrder', searchSupported: true, relatedActions: ['salesOrder.view'] },
  { path: '/app/procurement', description: 'Procurement — supplier inquiries, offer comparison, purchase orders', searchSupported: false, relatedActions: [] },
  { path: '/app/purchase-orders', description: 'Purchase orders — orders placed to suppliers', entityType: 'purchaseOrder', searchSupported: true, relatedActions: [] },
  { path: '/app/shipments', description: 'Shipments and logistics — tracking, landed cost, transport documents', entityType: 'shipment', searchSupported: true, relatedActions: [] },
  { path: '/app/inventory', description: 'Inventory — stock levels, warehouse movements', searchSupported: false, relatedActions: [] },
  { path: '/app/balances', description: 'Balances — accounts receivable/payable, payments, overdue invoices', searchSupported: false, relatedActions: ['balance.view'] },
  { path: '/app/trials', description: 'Trial shipments — trial cases, reports, conversions to sales', searchSupported: false, relatedActions: [] },
  { path: '/app/claims', description: 'Claims and RMA — client/supplier complaints, resolutions', searchSupported: false, relatedActions: [] },
  { path: '/app/reports', description: 'Reports — sales, margin, receivables, shipment delays, RFQ conversion', searchSupported: false, relatedActions: ['report.generate'] },
  { path: '/app/inbox', description: 'Inbox — incoming messages from Telegram, email; route to RFQ or order', searchSupported: false, relatedActions: [] },
  { path: '/app/price-lists', description: 'Supplier price lists — import, mapping, history', searchSupported: false, relatedActions: [] },
  { path: '/app/products', description: 'Product catalog — SKUs, supplier links, pricing', entityType: 'product', searchSupported: true, relatedActions: [] },
  { path: '/app/document-templates', description: 'Document templates — edit HTML templates for quotations, invoices, CMR, packing list', searchSupported: false, relatedActions: [] },
  { path: '/app/compliance', description: 'GDPR compliance — DSAR requests, PII erasure, retention policy, security incidents', searchSupported: false, relatedActions: [] },
  { path: '/app/settings', description: 'Settings — users, roles, pricing rules, notifications, integrations, VAT', searchSupported: false, relatedActions: [] },
  { path: '/app/settings/vat', description: 'VAT/НДС settings — configure tax rates by country', searchSupported: false, relatedActions: [] },
  { path: '/app/settings/email', description: 'Email integration settings — connect Gmail account', searchSupported: false, relatedActions: [] },
  { path: '/app/settings/pricing', description: 'Pricing rules — markup/margin rules by manufacturer, client discounts', searchSupported: false, relatedActions: [] },
  { path: '/app/settings/notifications', description: 'Notification rules — configure alerts for overdue payments, low margin, etc.', searchSupported: false, relatedActions: [] },
  { path: '/app/help/manual', description: 'User manual — full documentation in RU/EN/HE', searchSupported: false, relatedActions: [] },
];
