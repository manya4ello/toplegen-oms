import { randomUUID } from 'node:crypto';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';
import { RequestContextService } from '../common/request-context.service';
import { AuditService } from '../users/audit.service';
import { ProductsService } from './products.service';
import type { AuthUser } from '../auth/auth.types';

const describePg = process.env.FEAT066_INBOX_EXTRACTION_ACTIONS_PG_TESTS === 'true' ? describe : describe.skip;
describePg('U2 native reviewed product create PostgreSQL', () => {
  const tenantId = randomUUID(), context = new TenantContextService();
  const run = <T>(work: () => T) => context.run(tenantId, work);
  const actor: AuthUser = { id: randomUUID(), tenantId, login: 'synthetic', displayName: 'Synthetic', roles: ['system_admin'], permissions: ['products.read', 'products.write'] };
  let prisma: PrismaService, audit: AuditService, service: ProductsService;
  const fields = () => ({ defaultName: `Reviewed product ${randomUUID()}`, baseUom: 'PCS', internalCode: `REV-${randomUUID()}`.toUpperCase(),
    manufacturerPartNumber: 'EXPLICIT-MPN', isActive: true, tracksSerial: false, tracksBatch: true });
  beforeAll(async () => {
    if (!process.env.DATABASE_URL || process.env.DATABASE_URL !== process.env.TEST_POSTGRES_URL || process.env.DATABASE_AUTO_CONNECT !== 'true')
      throw new Error('Requires explicit disposable DATABASE_URL=TEST_POSTGRES_URL');
    prisma = new PrismaService(context);
    await prisma.connectIfConfigured();
    await prisma.tenant.create({ data: { id: tenantId, slug: `reviewed-product-${tenantId}`, name: 'Synthetic product proof', isTestTenant: true, trialEndsAt: new Date('2030-01-01') } });
    audit = new AuditService(prisma, context, new RequestContextService());
    service = new ProductsService(prisma, audit, context);
  });
  afterEach(() => jest.restoreAllMocks());
  afterAll(async () => prisma?.$disconnect());

  it('keeps an aborted caller transaction out of cold and warm workspaces', async () => {
    await run(() => service.listProducts());
    const input = fields(); let candidateId = '';
    await expect(run(() => prisma.$transaction(async (tx) => {
      const candidate = await service.createProductInTransaction(input, tx);
      candidateId = candidate.product.id;
      expect(await tx.catalogProduct.count({ where: { tenantId, id: candidateId } })).toBe(1);
      throw new Error('Caller receipt/audit failed');
    }))).rejects.toThrow('Caller receipt/audit failed');
    await run(async () => {
      expect(await prisma.catalogProduct.count({ where: { tenantId, id: candidateId } })).toBe(0);
      expect((await service.listProducts()).some((row) => row.id === candidateId)).toBe(false);
      await expect(service.getProductWorkspace(candidateId)).rejects.toThrow();
      await expect(new ProductsService(prisma, audit, context).getProductWorkspace(candidateId)).rejects.toThrow();
    });
  });
  it('commits a candidate with exact native metadata, no prices/links and no duplicate audit on publication', async () => {
    const input = fields();
    const candidate = await run(() => prisma.$transaction((tx) => service.createProductInTransaction(input, tx)));
    service.publishCommittedProduct(candidate);
    await run(async () => {
      expect(await prisma.catalogProduct.findFirst({ where: { tenantId, id: candidate.product.id } })).toMatchObject({
        manufacturerPartNumber: 'EXPLICIT-MPN', baseUomCode: 'pcs', tracksBatch: true, lifecycleStatus: 'candidate', costPrice: null, msrpPrice: null });
      expect(await prisma.catalogSupplierProductLink.count({ where: { productId: candidate.product.id } })).toBe(0);
      expect(await prisma.authAuditEvent.count({ where: { tenantId, entityId: candidate.product.id } })).toBe(0);
      expect((await new ProductsService(prisma, audit, context).getProductWorkspace(candidate.product.id)).product.id).toBe(candidate.product.id);
    });
  });
  it('retains ordinary native create normalization and one product.created audit', async () => {
    const input = fields();
    const candidate = await run(() => service.createProduct({ code: input.internalCode, name: input.defaultName, uom: 'PCS', isActive: false }, actor));
    await run(async () => {
      expect((await service.getProductWorkspace(candidate.product.id)).product).toMatchObject({ internalCode: input.internalCode, baseUom: 'pcs', isActive: false });
      expect(await prisma.authAuditEvent.count({ where: { tenantId, entityId: candidate.product.id, action: 'product.created' } })).toBe(1);
    });
  });
});
