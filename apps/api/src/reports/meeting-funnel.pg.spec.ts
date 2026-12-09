import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { TenantContextService } from '../common/tenant-context.service';
import { CurrenciesService } from '../currencies/currencies.service';
import { PrismaService } from '../database/prisma.service';
import { MeetingClassificationService } from './meeting-classification.service';
import { MeetingFunnelService } from './meeting-funnel.service';

const describePg = process.env.TEST_POSTGRES_URL ? describe : describe.skip;
describePg('meeting funnel and company classification on persisted evidence', () => {
  const tenantId = randomUUID(), foreign = randomUUID(), manager = randomUUID();
  const actor: AuthUser = { id: manager, tenantId, displayName: 'Meeting director', login: 'meeting@example.test',
    roles: ['director'], permissions: ['companies.read', 'rfq.read', 'quotation.read', 'sales_order.read'] };
  const context = { getTenantId: () => tenantId } as TenantContextService;
  const originalUrl = process.env.DATABASE_URL, originalAuto = process.env.DATABASE_AUTO_CONNECT;
  let db: PrismaService, classification: MeetingClassificationService, funnel: MeetingFunnelService;
  const own = randomUUID(), local = randomUUID(), abroad = randomUUID(), unknown = randomUUID(), uat = randomUUID(), hidden = randomUUID();
  const week = { from: '2026-11-29', to: '2026-12-05' };
  const month = { from: '2026-11-01', to: '2026-11-30' };
  async function rfq(number: string, date: string, requester: string, end?: string) {
    return db.salesRfq.create({ data: { tenantId, rfqNo: number, receivedAt: new Date(date), requesterCompanyId: requester,
      requesterCompanyName: 'Persisted requester', endCustomerCompanyId: end, responsibleUserName: actor.displayName, status: 'new' } });
  }
  async function quote(number: string, price: string, sent: string | null, extra: Partial<Prisma.SalesQuotationUncheckedCreateInput> = {}) {
    return db.salesQuotation.create({ data: { tenantId, quotationNo: number, currentRevisionNo: 1, currencyCode: 'USD',
      totalAmount: price, revisionsJson: [], status: 'sent', requesterCompanyId: abroad, requesterCompanyName: 'Named customer',
      responsibleUserName: actor.displayName, validUntil: '2027-01-01', documentSentAt: sent ? new Date(sent) : null, timelineJson: [], ...extra } });
  }
  async function order(number: string, date: string | null, extra: Partial<Prisma.SalesOrderUncheckedCreateInput> = {}) {
    return db.salesOrder.create({ data: { tenantId, orderNo: number, status: 'confirmed', customerCompanyName: 'Named customer',
      companyId: local, responsibleUserId: manager, responsibleUserName: actor.displayName, currencyCode: 'ILS', totalAmount: '63',
      confirmedAt: date ? new Date(date) : null, promisedDate: '', linkedQuotationNo: '', linkedRfqNo: '', paymentTerms: '',
      incoterm: '', balanceSummary: '', nextAction: '', linesJson: [], fulfillmentJson: {}, linkedQuotationJson: {}, linkedShipmentsJson: [], timelineJson: [], ...extra } });
  }
  beforeAll(async () => {
    process.env.DATABASE_URL = process.env.TEST_POSTGRES_URL;
    process.env.DATABASE_AUTO_CONNECT = 'true';
    db = new PrismaService(context); await db.connectIfConfigured();
    classification = new MeetingClassificationService(db, context);
    funnel = new MeetingFunnelService(db, context, new CurrenciesService(db, {} as never, context), classification);
    for (const [id, name] of [[tenantId, 'Meeting organization'], [foreign, 'Another organization']] as const) {
      await db.tenant.create({ data: { id, name, slug: 'meeting-' + id, trialEndsAt: new Date('2035-01-01') } });
    }
    for (const [id, displayName, countryCode] of [
      [own, 'Meeting organization (Internal)', null], [local, 'Local buyer', 'IL'], [abroad, 'Foreign buyer', 'DE'],
      [unknown, 'Покупатель — на проверку', null], [uat, 'UAT buyer', null], [hidden, 'Secluded buyer', null],
    ] as const) {
      await db.crmCompany.create({ data: { id, tenantId, displayName, legalName: displayName, countryCode,
        managerUserId: id === hidden ? randomUUID() : manager } });
    }
    await db.systemSettings.create({ data: { tenantId, key: 'company.name', value: 'Meeting organization' } });
    await db.exchangeRate.create({ data: { tenantId, fromCurrency: 'USD', toCurrency: 'ILS', rateDate: new Date('2026-11-25'), rate: '3.5', source: 'manual' } });
    await db.exchangeRate.create({ data: { tenantId: foreign, fromCurrency: 'GBP', toCurrency: 'ILS', rateDate: new Date('2026-11-25'), rate: '99', source: 'manual' } });
    const alternatives = await rfq('RFQ-ALTERNATIVES', '2026-11-02', local);
    await quote('QUOTE-OPTION-ONE', '12', '2026-11-03', { linkedRfqId: alternatives.id });
    await quote('QUOTE-OPTION-TWO', '12', '2026-11-04', { linkedRfqId: alternatives.id });
    const earlier = await rfq('RFQ-OCTOBER', '2026-10-20', own, abroad);
    const inside = await rfq('RFQ-WEEK', '2026-11-29', own, local);
    const unassigned = await rfq('RFQ-UNSPECIFIED', '2026-11-30', own);
    await rfq('RFQ-UNKNOWN', '2026-11-29', unknown);
    await rfq('RFQ-TEST-SOURCE', '2026-11-29', uat);
    await rfq('RFQ-SECLUDED', '2026-11-29', hidden);
    const testRfq = await rfq('RFQ-UAT-01', '2026-11-29', local);
    await quote('QUOTE-SEEN-IN-DECEMBER', '999', '2026-12-01', { linkedRfqNo: earlier.rfqNo, requesterCompanyId: own,
      currentRevisionNo: 3, revisionsJson: [{ revisionNo: 1, sentAt: '2026-12-01', totalAmount: '10', currencyCode: 'USD' },
        { revisionNo: 2, sentAt: '2026-12-04', totalAmount: '15', currencyCode: 'USD' },
        { revisionNo: 3, sentAt: '2026-12-08', totalAmount: '999', currencyCode: 'USD' }] });
    const linked = await quote('QUOTE-VALUED', '12.50', '2026-11-30', { linkedRfqId: inside.id, requesterCompanyId: own });
    await quote('QUOTE-NEXT-WEEK', '200', '2026-12-07', { linkedRfqId: inside.id });
    await quote('QUOTE-BLANK', '6', null);
    await quote('QUOTE-FUTURE-PRICE', '55', '2026-12-02', { revisionsJson: [
      { revisionNo: 1, sentAt: '2026-12-07', currencyCode: 'USD', totalAmount: '55' },
    ] });
    await quote('QUOTE-DRAFT', '900', null, { status: 'draft' });
    await quote('QUOTE-WITHOUT-RATE', '2', '2026-12-02', { currencyCode: 'GBP' });
    await quote('QUOTE-CONTRADICTORY-DOLLAR', '$25.00', '2026-12-02', { currencyCode: 'ILS' });
    await quote('QUOTE-AMBIGUOUS-CURRENCY', '20 EUR', '2026-12-02');
    await quote('QUOTE-LEGACY-ACCOUNT', '9', '2026-12-01', { requesterCompanyId: null, requesterCompanyName: 'Historical UAT buyer' });
    await quote('QUOTE-LINKED-TEST', '8', '2026-12-02', { linkedRfqId: testRfq.id });
    await order('SO-DECEMBER', '2026-12-05T21:59:59.999Z', { companyId: own, linkedQuotationNo: linked.quotationNo });
    const documented = await order('SO-DOCUMENTARY', '2026-12-02', { companyId: own });
    await db.salesOrderDocumentaryLink.create({ data: { tenantId, salesOrderId: documented.id, rfqId: unassigned.id, revision: 1 } });
    await order('SO-UNKNOWN-DATE', null);
    await order('SO-OUTSIDE', '2026-12-06');
    await quote('SECRET-FOREIGN', '1234', '2026-12-02', { tenantId: foreign, linkedRfqNo: earlier.rfqNo });
  });
  afterAll(async () => {
    if (db) {
      for (const tid of [tenantId, foreign]) {
        await db.salesOrderDocumentaryLink.deleteMany({ where: { tenantId: tid } });
        await db.salesOrder.deleteMany({ where: { tenantId: tid } });
        await db.salesQuotation.deleteMany({ where: { tenantId: tid } });
        await db.salesRfq.deleteMany({ where: { tenantId: tid } });
        await db.crmCompany.deleteMany({ where: { tenantId: tid } });
        await db.exchangeRate.deleteMany({ where: { tenantId: tid } });
        await db.systemSettings.deleteMany({ where: { tenantId: tid } });
        await db.tenant.deleteMany({ where: { id: tid } });
      }
      await db.$disconnect();
    }
    if (originalUrl === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = originalUrl;
    if (originalAuto === undefined) delete process.env.DATABASE_AUTO_CONNECT; else process.env.DATABASE_AUTO_CONNECT = originalAuto;
  });
  it('uses independent stage dates, evidenced versions and FX on the valuation date across the two reporting periods', async () => {
    const weekly = await funnel.read(actor, week), november = await funnel.read(actor, month);
    const weeklyQuote = weekly.rows.find(row => row.number === 'QUOTE-SEEN-IN-DECEMBER')!;
    expect(weeklyQuote).toMatchObject({ stage: 'quote', date: '2026-12-01', amount: '15', valuationDate: '2026-12-04', ilsAmount: '52.5',
      rateDate: '2026-11-25', rateBasis: 'prior_day', party: { id: abroad, territory: 'abroad' } });
    expect(november.rows.map(r => r.number)).not.toContain(weeklyQuote.number);
    expect(november.rows.find(r => r.number === 'RFQ-ALTERNATIVES')).toMatchObject({
      amount: null, valuationHref: null, amountBasis: 'multiple_sent_quotations', issues: ['missing_amount'],
    });
    const original = weekly.rows.find(r => r.number === 'RFQ-WEEK')!;
    expect(original).toMatchObject({ amount: '12.5', currency: 'USD', ilsAmount: '43.75', amountBasis: 'linked_sent_quotation',
      valuationHref: expect.stringContaining('/app/quotations/'), party: { id: local, territory: 'israel' } });
    expect(november.rows.find(r => r.number === original.number)).toEqual(original);
    expect(weekly.rows.find(r => r.number === 'SO-DECEMBER')).toMatchObject({ date: '2026-12-05', currency: 'ILS', amount: '63',
      ilsAmount: '63', rateBasis: 'identity', party: { id: local, territory: 'israel' } });
    expect(weekly.rows.find(r => r.number === 'SO-DOCUMENTARY')).toMatchObject({ party: { id: null, territory: 'customer_unspecified' } });
    const rfqs = weekly.summary.stages.find(s => s.stage === 'rfq')!;
    expect(rfqs.groups.find(g => g.territory === 'israel')).toMatchObject({ documentCount: 1, currencies: [{ currency: 'USD', amount: '12.5' }] });
    expect(rfqs.groups.find(g => g.territory === 'customer_unspecified')).toMatchObject({ documentCount: 1, ilsAmount: null, coverage: { missingAmount: 1 } });
    for (const excluded of ['SO-OUTSIDE', 'QUOTE-NEXT-WEEK']) expect(weekly.rows.map(r => r.number)).not.toContain(excluded);
    expect(JSON.stringify(weekly)).not.toContain('SECRET-FOREIGN');
  });
  it('keeps undated sent and confirmed evidence outside period totals and separates missing currency, price and rate', async () => {
    const result = await funnel.read(actor, week);
    expect(result.unallocated.map(r => r.number).sort()).toEqual(['QUOTE-BLANK', 'SO-UNKNOWN-DATE']);
    expect(result.unallocated.every(r => r.date === null && r.issues.includes('missing_date') && r.href.startsWith('/app/'))).toBe(true);
    expect(result.rows.find(r => r.number === 'QUOTE-WITHOUT-RATE')).toMatchObject({ amount: '2', currency: 'GBP', ilsAmount: null, issues: ['missing_rate'] });
    expect(result.rows.find(r => r.number === 'QUOTE-CONTRADICTORY-DOLLAR')).toMatchObject({ amount: '25', currency: null, ilsAmount: null, rate: null, issues: ['missing_currency'] });
    expect(result.rows.find(r => r.number === 'QUOTE-AMBIGUOUS-CURRENCY')).toMatchObject({ amount: '20', currency: null, issues: ['missing_currency'] });
    expect(result.rows.find(r => r.number === 'QUOTE-FUTURE-PRICE')).toMatchObject({ date: '2026-12-02', amount: null, issues: ['missing_amount'] });
    expect(result.rows.find(r => r.number === 'RFQ-UNKNOWN')).toMatchObject({ review: true, issues: expect.arrayContaining(['review', 'missing_amount']) });
  });
  it('filters explicit UAT records and companies, labels included UAT and scopes country corrections and report data to the caller', async () => {
    const restricted = { ...actor, roles: ['sales_manager'] };
    const normal = await funnel.read(restricted, week);
    const ctx = await classification.context(restricted);
    expect(ctx.companiesWithoutCountry).toEqual(expect.arrayContaining([{ id: unknown, name: 'Покупатель — на проверку', review: true, uat: false, href: '/app/companies/' + unknown }]));
    for (const excluded of [uat, hidden]) expect(ctx.companiesWithoutCountry.map(c => c.id)).not.toContain(excluded);
    expect(ctx.party(hidden, 'Leaked name')).toMatchObject({ id: null, name: null, countryCode: null });
    expect(ctx.party(own, 'Meeting organization', null, 'Unlinked end buyer')).toMatchObject({ id: null, name: 'Unlinked end buyer', territory: 'unknown_country' });
    expect(normal.rows.map(r => r.number)).not.toContain('RFQ-SECLUDED');
    expect(normal.rows.every(r => !r.uat)).toBe(true);
    expect(normal.rows.some(r => r.number === 'QUOTE-LEGACY-ACCOUNT')).toBe(false);
    const all = await funnel.read(restricted, { ...week, includeUat: true });
    expect(all.rows.filter(r => r.uat).map(r => r.number).sort()).toEqual(['QUOTE-LEGACY-ACCOUNT', 'QUOTE-LINKED-TEST', 'RFQ-TEST-SOURCE', 'RFQ-UAT-01']);
    expect((await classification.context(restricted,true)).companiesWithoutCountry.find(c => c.id === uat)?.uat).toBe(true);
    for (const denied of [{ ...actor, tenantId: foreign }, { ...actor, principalType: 'service' as const }, { ...actor, portalRole: 'customer' },
      { ...actor, permissions: actor.permissions.filter(p => p !== 'quotation.read') }]) await expect(funnel.read(denied, week)).rejects.toMatchObject({ status: 403 });
    await expect(funnel.read(restricted, { ...week, includeUat: true }, ctx)).rejects.toMatchObject({ status: 403 });
  });

  it.each([
    { tag: 'WINTER', first: '2026-11-29', last: '2026-12-05', previous: '2026-11-22', previousEnd: '2026-11-28',
      opens: '2026-11-28T22:00:00.000Z', closes: '2026-12-05T22:00:00.000Z' },
    { tag: 'DST', first: '2026-03-22', last: '2026-03-28', previous: '2026-03-15', previousEnd: '2026-03-21',
      opens: '2026-03-21T22:00:00.000Z', closes: '2026-03-28T21:00:00.000Z' },
  ])('uses Jerusalem midnight for the $tag period, quotation valuation, FX and previous window', async w => {
    const before = (instant: string) => new Date(Date.parse(instant) - 1).toISOString();
    const previousOrder = await order('SO-BEFORE-' + w.tag, before(w.opens));
    const firstOrder = await order('SO-FIRST-' + w.tag, w.opens);
    const lastOrder = await order('SO-LAST-' + w.tag, before(w.closes));
    const nextOrder = await order('SO-NEXT-' + w.tag, w.closes);
    const oldRfq = await rfq('RFQ-BEFORE-' + w.tag, before(w.opens), abroad);
    const currentRfq = await rfq('RFQ-FIRST-' + w.tag, w.opens, abroad);
    const nextRfq = await rfq('RFQ-NEXT-' + w.tag, w.closes, abroad);
    const olderPrice = await quote('QUOTE-BEFORE-' + w.tag, '1', before(w.opens));
    const revised = await quote('QUOTE-REVISIONS-' + w.tag, '500', null, {
      linkedRfqId: currentRfq.id, currentRevisionNo: 3, currencyCode: 'CHF', revisionsJson: [
        { sentAt: w.opens, totalAmount: '3', currencyCode: 'CHF' },
        { sentAt: before(w.closes), totalAmount: '5', currencyCode: 'CHF' },
        { sentAt: w.closes, totalAmount: '500', currencyCode: 'CHF' },
      ],
    });
    const calendarDate = await quote('QUOTE-CALENDAR-' + w.tag, '7', null, {
      revisionsJson: [{ sentAt: w.last, totalAmount: '7', currencyCode: 'CHF' }],
    });
    for (const [day, rate] of [[w.previousEnd, '2'], [w.first, '3'], [w.last, '4']] as const) {
      await db.exchangeRate.create({ data: { tenantId, fromCurrency: 'CHF', toCurrency: 'ILS', rateDate: new Date(day), rate, source: 'manual' } });
    }
    const current = await funnel.read(actor, { from: w.first, to: w.last });
    const previous = await funnel.read(actor, { from: w.previous, to: w.previousEnd });
    const currentById = new Map(current.rows.map(row => [row.documentId, row]));
    const previousById = new Map(previous.rows.map(row => [row.documentId, row]));
    for (const doc of [previousOrder, oldRfq, olderPrice]) {
      expect(previousById.get(doc.id)?.date).toBe(w.previousEnd);
      expect(currentById.has(doc.id)).toBe(false);
    }
    for (const doc of [firstOrder, currentRfq, revised]) {
      expect(currentById.get(doc.id)?.date).toBe(w.first);
      expect(previousById.has(doc.id)).toBe(false);
    }
    expect(currentById.get(lastOrder.id)?.date).toBe(w.last);
    for (const doc of [nextRfq, nextOrder]) expect(currentById.has(doc.id)).toBe(false);
    for (const doc of [currentRfq, revised]) expect(currentById.get(doc.id)).toMatchObject({
      amount: '5', valuationDate: w.last, rate: '4', ilsAmount: '20', rateDate: w.last, rateBasis: 'same_day', rateSource: 'manual',
    });
    expect(currentById.get(calendarDate.id)).toMatchObject({ date: w.last, valuationDate: w.last, ilsAmount: '28' });
  });

  it('includes both occurrences of a repeated historical Jerusalem midnight', async () => {
    const day = { from: '2000-10-06', to: '2000-10-06' };
    for (const [number, instant] of [
      ['SO-PREVIOUS-DAY', '2000-10-05T20:59:59.999Z'],
      ['SO-FIRST-MIDNIGHT', '2000-10-05T21:00:00Z'],
      ['SO-SECOND-MIDNIGHT', '2000-10-05T22:00:00Z'],
      ['SO-NEXT-DAY', '2000-10-06T22:00:00Z'],
    ] as const) await order(number, instant);
    const result = await funnel.read(actor, day);
    expect(result.rows.map(row => row.number).sort()).toEqual(['SO-FIRST-MIDNIGHT', 'SO-SECOND-MIDNIGHT']);
  });
});
