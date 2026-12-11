const counter = { type: 'integer', minimum: 0 };
const text = { type: 'string' };
const nullableText = { type: ['string', 'null'] };
const periods = ['week', 'month', 'quarter', 'year'];
const sections = ['shipments', 'purchases', 'funnel', 'tradeReceipts', 'invoices', 'receipts'];
const comparisons = ['current', 'previous', 'unallocated'];
const stages = ['rfq', 'quote', 'order'];
const issues = ['missing_date', 'missing_amount', 'missing_currency', 'missing_rate', 'review'];
const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const array = (items: object) => ({ type: 'array', items });
const object = (properties: Record<string, unknown>, required = Object.keys(properties)) => ({ type: 'object', required, properties });
const query = (name: string, schema: object, description?: string, required = false) => ({ in: 'query', name, schema, description, required });
const json = (description: string, schema: string) => ({ description, content: { 'application/json': { schema: ref(schema) } } });
const errors = {
  '400': { $ref: '#/components/responses/BadRequest' }, '401': { $ref: '#/components/responses/Unauthorized' },
  '403': { $ref: '#/components/responses/Forbidden' }, '503': { description: 'Report database unavailable' },
};
const permissions = { 'x-required-permissions': ['dashboard.read'] };
const periodQuery = [
  query('period', { type: 'string', enum: periods, default: 'week' }),
  query('anchor', { type: 'string', format: 'date' }, 'Calendar date within the chosen period in Asia/Jerusalem. Weeks are Sunday through Saturday.'),
  query('includeUat', { type: 'boolean', default: false }, 'Include explicitly classified test records.'),
];

export function meetingReportPaths() {
  return {
    '/api/v1/analytics/meeting': {
      get: { operationId: 'getMeetingReport', summary: 'Current and previous meeting report', ...permissions,
        description: 'Human staff token only. Section permissions also apply, including purchase cost access. Dated actual dispatch evidence enters shipment totals. iCount accounting remains explicitly unavailable without a verified source.',
        parameters: periodQuery, responses: { '200': json('Meeting report', 'MeetingReport'), ...errors } },
    },
    '/api/v1/analytics/meeting/rows': {
      get: { operationId: 'listMeetingReportRows', summary: 'Read meeting report evidence and gaps', ...permissions,
        parameters: [...periodQuery, query('section', { type: 'string', enum: sections }, 'Report section', true),
          query('comparison', { type: 'string', enum: comparisons, default: 'current' }), query('issue', { type: 'string', enum: issues }),
          query('stage', { type: 'string', enum: stages }, 'Optional funnel stage. Applies only when section=funnel.'),
          query('offset', counter), query('limit', { type: 'integer', minimum: 1, maximum: 200, default: 50 })],
        responses: { '200': json('Report evidence page', 'MeetingEvidencePage'), ...errors } },
    },
    '/api/v1/analytics/meeting/excel': {
      get: { operationId: 'downloadMeetingReport', summary: 'Download the meeting report workbook', ...permissions, parameters: periodQuery,
        responses: { '200': { description: 'XLSX built from the same authorized summary and evidence', content: {
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': { schema: { type: 'string', format: 'binary' } },
        } }, ...errors } },
    },
  };
}

export function meetingReportSchemas() {
  const totals = {
    documentCount: counter, rowCount: counter, currencies: array(object({ currency: text, amount: text })), ilsAmount: nullableText,
    coverage: object({ missingDate: counter, missingAmount: counter, missingCurrency: counter, missingRate: counter, review: counter }),
  };
  const hidden = object({ status: { const: 'permission_required' } });
  const territory = { type: 'string', enum: ['israel', 'abroad', 'unknown_country', 'customer_unspecified'] };
  const group = object({ key: text, name: nullableText, companyId: nullableText, countryCode: nullableText, territory, ...totals });
  const section = { oneOf: [hidden, object({ status: { const: 'available' }, ...totals, territories: array(object({ territory, ...totals })), groups: array(group) })] };
  const funnel = { oneOf: [hidden, object({ status: { const: 'available' }, stages: array(object({
    stage: { enum: stages }, ...totals, groups: array(object({ territory, ...totals })),
  })) })] };
  const date = { type: 'string', format: 'date' };
  const fiscal = { oneOf: [...section.oneOf, object({ status: { const: 'partial' }, coveredThrough: date, ...totals, territories: array(object({ territory, ...totals })), groups: array(group) }), object({ status: { enum: ['source_disconnected', 'source_unverified'] } })] };
  const receiptMetrics = { linked: object(totals), additional: object(totals), combined: { oneOf: [object(totals), { type: 'null' }] },
    overlapStatus: { enum: ['reconciled', 'unresolved'] } };
  const receiptReconciliation = { oneOf: [object({ status: { enum: ['permission_required', 'source_disconnected', 'source_unverified'] } }),
    object({ status: { const: 'available' }, ...receiptMetrics }), object({ status: { const: 'partial' }, coveredThrough: date, ...receiptMetrics })] };
  const window = object({ receiptReconciliation, from: date, to: date, shipments: section, purchases: section, tradeReceipts: section, invoices: fiscal, receipts: fiscal, funnel });
  const accounting = { oneOf: [object({ status: { const: 'partial' }, coveredThrough: date }), object({ status: { enum: ['available', 'permission_required', 'source_disconnected', 'source_unverified'] } })] };
  const party = object({ id: nullableText, name: nullableText, countryCode: nullableText, territory, review: { type: 'boolean' }, uat: { type: 'boolean' } });
  const row = object({ rowId: text, documentId: text, number: text, href: text, source: { type: 'string', enum: ['shipment', 'direct_trade', 'purchase_order', 'direct_trade_payment', 'fiscal_document', 'rfq', 'quotation', 'sales_order'] },
    date: nullableText, dateBasis: nullableText, stage: { enum: stages }, party, currency: nullableText,
    amount: nullableText, ilsAmount: nullableText, quantity: nullableText, uom: nullableText,
    rate: nullableText, rateDate: nullableText, rateSource: nullableText, rateBasis: { enum: ['identity', 'same_day', 'prior_day', null] },
    amountBasis: text, valuationDate: nullableText, valuationHref: nullableText,
    review: { type: 'boolean' }, uat: { type: 'boolean' }, issues: array({ enum: issues }), reasons: array(text),
  }, ['rowId', 'documentId', 'number', 'href', 'source', 'date', 'party', 'currency', 'amount', 'ilsAmount', 'review', 'uat', 'issues', 'reasons']);
  return {
    MeetingReport: object({ period: { enum: periods }, anchor: date, includeUat: { type: 'boolean' }, timeZone: { const: 'Asia/Jerusalem' },
      current: window, previous: window, unallocated: object({ shipments: section, purchases: section, tradeReceipts: section, invoices: fiscal, receipts: fiscal, funnel: section }),
      invoices: accounting, receipts: accounting,
      companiesWithoutCountry: object({ status: { enum: ['available', 'permission_required'] }, total: counter,
        rows: array(object({ id: text, name: text, href: text, review: { type: 'boolean' }, uat: { type: 'boolean' } })) }),
      coverageSources: object({ legacyDirectTradeShipments: { enum: ['unverified_dispatch_date', 'permission_required'] } }),
    }),
    MeetingEvidencePage: { oneOf: [
      object({ status: { enum: ['available', 'permission_required', 'source_disconnected', 'source_unverified'] }, total: counter, limit: counter, offset: counter, rows: array(row) }),
      object({ status: { const: 'partial' }, coveredThrough: date, total: counter, limit: counter, offset: counter, rows: array(row) }),
    ] },
  };
}
