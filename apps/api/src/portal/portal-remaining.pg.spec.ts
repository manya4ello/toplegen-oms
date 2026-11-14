import { createHash, randomUUID } from 'node:crypto';
import { PrismaService } from '../database/prisma.service';
import { wrapPrismaServiceWithTenantGuard } from '../database/tenant-guard.proxy';
import { TenantContextService } from '../common/tenant-context.service';
import { PortalService } from './portal.service';
import type { PortalPrincipal } from './portal-auth.service';

const describePg = process.env.FEAT106_PORTAL_PG_TESTS === 'true' ? describe : describe.skip;
describePg('FEAT-106 persistent customer projections', () => {
  const context = new TenantContextService();
  const tenantId = randomUUID(), companyId = randomUUID(), foreignCompanyId = randomUUID();
  const rfqId = randomUUID(), foreignRfqId = randomUUID(), managerId = randomUUID();
  let base: PrismaService, service: PortalService;
  const principal: PortalPrincipal = { portalUserId: randomUUID(), activeTenantId: tenantId, allTenantIds: [tenantId], companyId, companyName: 'Identical name', name: 'Synthetic', email: 'portal@example.test', lang: 'en', canPlaceOrders: true };
  const run = <T>(work: () => T) => context.run(tenantId, work);
  beforeAll(async () => {
    if (!process.env.DATABASE_URL || process.env.DATABASE_URL !== process.env.TEST_POSTGRES_URL || process.env.DATABASE_AUTO_CONNECT !== 'true' || process.env.TENANT_GUARD_GLOBAL !== 'true') throw new Error('Requires isolated PostgreSQL and tenant guard');
    base = new PrismaService(context); await base.connectIfConfigured();
    await base.tenant.create({ data: { id: tenantId, slug: `feat106-${tenantId}`, name: 'Synthetic portal', isTestTenant: true, trialEndsAt: new Date('2030-01-01') } });
    await base.authUser.create({ data: { id: managerId, tenantId, login: `${managerId}@example.test`, email: 'manager@example.test', displayName: 'Manager', rolesJson: [], permissionsJson: [] } });
    for (const id of [companyId, foreignCompanyId]) await base.crmCompany.create({ data: { id, tenantId, legalName: 'Identical name', displayName: 'Identical name', managerUserId: managerId } });
    for (const [id, owner] of [[rfqId, companyId], [foreignRfqId, foreignCompanyId]]) await base.salesRfq.create({ data: { id, tenantId, rfqNo: `TEST-${id}`, requesterCompanyId: owner, requesterCompanyName: 'Identical name', responsibleUserName: 'Private operator', status: 'new', receivedAt: new Date() } });
    for (const owner of [companyId, foreignCompanyId]) await base.trialCase.create({ data: { tenantId, caseNo: `TR-${owner}`, status: 'open', clientCompanyId: owner, clientCompanyName: 'Identical name', responsibleUser: 'Private', issuedAt: new Date(), timelineJson: [], notes: 'Private notes', reportText: 'Private report', items: { create: [{ lineNo: 1, productName: 'Synthetic tool', quantity: 2, uomCode: 'pcs', unitPrice: 99, notes: 'Private item' }] } } });
    service = new PortalService(wrapPrismaServiceWithTenantGuard(base), {} as never, {} as never, {} as never, context, {} as never);
  });
  afterAll(async () => {
    if (!base) return;
    await base.trialCase.deleteMany({ where: { tenantId } });
    await base.salesRfq.deleteMany({ where: { tenantId } });
    await base.crmCompany.deleteMany({ where: { tenantId } });
    await base.authUser.deleteMany({ where: { tenantId } });
    await base.emailSecurityState.deleteMany({ where: { tenantId } });
    await base.tenant.deleteMany({ where: { id: tenantId } });
    await base.$disconnect();
  });
  it('rejects same-name foreign RFQ and hides internal trial fields', async () => {
    await expect(run(() => service.getMyRfq(rfqId, principal))).resolves.toMatchObject({ id: rfqId });
    await expect(run(() => service.getMyRfq(foreignRfqId, principal))).rejects.toMatchObject({ status: 404 });
    const trials = await run(() => service.getMyTrials(principal));
    expect(trials.items).toHaveLength(1);
    expect(trials.items[0]?.caseNo).toBe(`TR-${companyId}`);
    expect(JSON.stringify(trials)).not.toContain('Private');
    expect(trials.items[0]?.items[0]).not.toHaveProperty('unitPrice');
  });
  it('reflects current assignment and disabled manager without invented contacts', async () => {
    expect((await run(() => service.getAccountManager(principal))).email).toBe('manager@example.test');
    await base.authUser.update({ where: { id: managerId }, data: { isActive: false } });
    await expect(run(() => service.getAccountManager(principal))).resolves.toEqual({ state: 'unavailable', name: null, email: null, phone: null });
  });
  it('independently verifies real stored artifact ownership visibility and integrity', async () => {
    const quoteIds: string[] = [], docIds: string[] = [];
    const bytes = Buffer.from('%PDF-1.4\nsynthetic owned artifact\n%%EOF');
    const make = async (company: string | null, status: string, sent: string, payload: Buffer | null = bytes, hash: string | null = null) => {
      const revisionId = randomUUID();
      const revision = { revisionId, revisionNo: 1, status, createdAt: '2026-01-01', sentAt: status === 'sent' ? '2026-01-02' : null, currencyCode: 'USD', exchangeRateAtQuote: '1', validUntil: '2030-01-01', incoterm: 'EXW', paymentTerms: 'Net 30', subtotal: '10', totalAmount: '10', lines: [] };
      const q = await base.salesQuotation.create({ data: { tenantId, quotationNo: `TEST-${randomUUID()}`, requesterCompanyId: company, requesterCompanyName: 'Identical name', status, currentRevisionNo: 1, responsibleUserName: 'Private', currencyCode: 'USD', totalAmount: '10', validUntil: '2030-01-01', revisionsJson: [revision], timelineJson: [] } });
      quoteIds.push(q.id);
      const d = await base.docGeneratedDocument.create({ data: { tenantId, entityType: 'quotation', entityId: q.id, documentType: 'quotation', language: 'en', title: 'Synthetic PDF', htmlContent: '', createdByLogin: 'synthetic', sendStatus: sent, ...(payload ? { pdfContent: payload, renderSnapshotJson: { synthetic: true }, sourceRevisionId: revisionId, sourceRevisionNo: 1 } : {}), artifactSize: payload?.length ?? null, artifactSha256: payload ? hash ?? createHash('sha256').update(payload).digest('hex') : null } });
      docIds.push(d.id); return d.id;
    };
    try {
      const owned = await make(companyId, 'sent', 'sent');
      expect(await run(() => service.getMyDocumentArtifact('generated_document', owned, principal))).toEqual(bytes);
      const denied = [await make(foreignCompanyId, 'sent', 'sent'), await make(null, 'sent', 'sent'), await make(companyId, 'draft', 'sent'), await make(companyId, 'sent', 'created')];
      for (const id of denied) await expect(run(() => service.getMyDocumentArtifact('generated_document', id, principal))).rejects.toMatchObject({ status: 404 });
      const list = await run(() => service.getMyDocuments(principal));
      expect(list.items.map(item => item.id)).toContain(owned);
      for (const id of denied) expect(list.items.map(item => item.id)).not.toContain(id);
      const absent = await make(companyId, 'sent', 'sent', null);
      await expect(run(() => service.getMyDocumentArtifact('generated_document', absent, principal))).rejects.toMatchObject({ status: 404 });
      const corrupt = await make(companyId, 'sent', 'sent', Buffer.from('<html>not a PDF</html>'));
      await expect(run(() => service.getMyDocumentArtifact('generated_document', corrupt, principal))).rejects.toMatchObject({ status: 400 });
      await expect(base.docGeneratedDocument.update({ where: { id: owned }, data: { artifactSize: bytes.length + 1 } })).rejects.toThrow();
      await expect(base.docGeneratedDocument.update({ where: { id: owned }, data: { artifactSha256: '0'.repeat(64) } })).rejects.toThrow();
    } finally {
      await base.docGeneratedDocument.deleteMany({ where: { id: { in: docIds }, tenantId } });
      await base.salesQuotation.deleteMany({ where: { id: { in: quoteIds }, tenantId } });
    }
  });
});
