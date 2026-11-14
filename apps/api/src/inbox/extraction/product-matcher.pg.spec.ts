import { randomUUID } from 'node:crypto';
import { TenantContextService } from '../../common/tenant-context.service';
import { PrismaService } from '../../database/prisma.service';
import { wrapPrismaServiceWithTenantGuard } from '../../database/tenant-guard.proxy';
import type { EmailExtractionPolicySnapshot } from '../../settings/email-extraction-settings.service';
import type { EvidencedExtractedItem } from './inbox-extraction-evidence';
import { ProductMatcherService } from './product-matcher.service';

const enabled = process.env.FEAT066_PRODUCT_MATCHER_PG_TESTS === 'true';
const describePostgres = enabled ? describe : describe.skip;
jest.setTimeout(30_000);
const policy: EmailExtractionPolicySnapshot = {
  schemaVersion: 1,
  revision: 1,
  confidenceThreshold: 0.8,
  falseSkuPatterns: [],
  policyHash: 'a'.repeat(64),
  patternsHash: 'b'.repeat(64),
};
const mention = (
  values: Partial<EvidencedExtractedItem>,
): EvidencedExtractedItem => ({
  rawText: 'synthetic',
  sku: null,
  mpn: null,
  brand: null,
  description: null,
  quantity: null,
  unit: null,
  unitPrice: null,
  currencyCode: null,
  confidence: 0.3,
  sourceEvidenceJson: { quote: 'synthetic' },
  ...values,
});

describePostgres('FEAT-066 product matcher real PostgreSQL contract', () => {
  const tenantIds = [randomUUID(), randomUUID()];
  const tenant = new TenantContextService();
  let base: PrismaService;
  let service: ProductMatcherService;
  const run = (
    items: EvidencedExtractedItem[],
    override = policy,
    tenantId = tenantIds[0],
  ) =>
    tenant.run(tenantId, () => service.matchItems(tenantId, items, override));
  const create = (values: Record<string, unknown> = {}) =>
    base.catalogProduct.create({
      data: {
        tenantId: tenantIds[0],
        internalCode: `synthetic-${randomUUID()}`,
        defaultName: 'precision cutter',
        baseUomCode: 'pcs',
        ...values,
      } as never,
    });
  beforeAll(async () => {
    if (
      !process.env.DATABASE_URL ||
      process.env.DATABASE_URL !== process.env.TEST_POSTGRES_URL ||
      process.env.DATABASE_AUTO_CONNECT !== 'true'
    )
      throw new Error(
        'Explicit disposable DATABASE_URL=TEST_POSTGRES_URL and DATABASE_AUTO_CONNECT=true required',
      );
    base = new PrismaService(tenant);
    if (!(await base.connectIfConfigured()))
      throw new Error('PostgreSQL connection required');
    service = new ProductMatcherService(
      wrapPrismaServiceWithTenantGuard(base),
      tenant,
    );
    for (const id of tenantIds)
      await base.tenant.create({
        data: {
          id,
          name: 'FEAT066 synthetic product matcher',
          slug: `feat066-product-${id}`,
          defaultCurrency: 'ILS',
          trialEndsAt: new Date('2030-01-01'),
          isTestTenant: true,
        },
      });
  });
  beforeEach(async () => {
    await base.catalogProduct.deleteMany({
      where: { tenantId: { in: tenantIds } },
    });
  });
  afterAll(async () => {
    if (!base) return;
    try {
      await base.catalogProduct.deleteMany({
        where: { tenantId: { in: tenantIds } },
      });
      await base.tenant.deleteMany({ where: { id: { in: tenantIds } } });
    } finally {
      await base.$disconnect();
    }
  });
  it('keeps mixed-case exact tiers and cross-tier ambiguity isolated to the active tenant', async () => {
    const a = await create({ internalCode: 'Exact-AbC' });
    const b = await create({
      identifiers: {
        create: { identifierType: 'barcode', identifierValue: 'exact-ABC' },
      },
    });
    await create({
      tenantId: tenantIds[1],
      manufacturerPartNumber: 'EXACT-ABC',
    });
    await create({ manufacturerPartNumber: 'EXACT-ABC', isActive: false });
    const [result] = await run([
      mention({ sku: 'exact-abc', description: 'wrong name' }),
    ]);
    expect(result).toMatchObject({
      matchStatus: 'ambiguous',
      matchedProductId: null,
      matchCandidates: [
        { id: a.id, score: 100 },
        { id: b.id, score: 90 },
      ],
      matching: { coverage: 'complete_exact', retrievedRows: 2 },
    });
    const [foreign] = await run(
      [mention({ sku: 'exact-abc' })],
      policy,
      tenantIds[1],
    );
    expect(foreign!.matchStatus).toBe('matched');
    expect(foreign!.matchCandidates).toHaveLength(1);
  });
  it('retrieves real Unicode/mixed-case descriptions with bounded private projection', async () => {
    for (const description of ['Фреза концевая', 'כרסם מדויק']) {
      await base.catalogProduct.deleteMany({
        where: { tenantId: { in: tenantIds } },
      });
      const a = await create({
        defaultName: description,
        brandName: 'AcMe',
        description: 'x'.repeat(10_000),
        costPrice: 123456.12,
      });
      await create({
        tenantId: tenantIds[1],
        defaultName: description,
        brandName: 'AcMe',
      });
      await create({
        defaultName: description,
        brandName: 'AcMe',
        isActive: false,
      });
      const [result] = await run([mention({ description, brand: 'ACME' })]);
      expect(result).toMatchObject({
        matchStatus: 'matched',
        matchedProductId: a.id,
        matching: { retrievedRows: 1, outcome: 'evaluated' },
      });
      expect(result!.matchCandidates[0]!.description).toHaveLength(1000);
      expect(JSON.stringify(result!.matchCandidates)).not.toMatch(
        /costPrice|123456|supplier|stock|msrp/,
      );
    }
  });
  it('escapes literal wildcard brand anchors instead of scanning unrelated products', async () => {
    await create({ brandName: 'Other', defaultName: 'unrelated' });
    const [result] = await run([mention({ brand: 'A_%' })]);
    expect(result).toMatchObject({
      matchStatus: 'not_found',
      matching: { outcome: 'evaluated', retrievedRows: 0 },
    });
  });
  it('marks 100-row exact/fuzzy saturation and the message row/mention bounds', async () => {
    await base.catalogProduct.createMany({
      data: Array.from({ length: 100 }, (_, n) => ({
        tenantId: tenantIds[0],
        internalCode: `bounded-${n}-${randomUUID()}`,
        defaultName: 'precision cutter',
        manufacturerPartNumber: 'SATURATED',
        baseUomCode: 'pcs',
      })),
    });
    const [exact] = await run([mention({ sku: 'SATURATED' })]);
    expect(exact).toMatchObject({
      matchStatus: 'ambiguous',
      matchedProductId: null,
      matching: { reason: 'exact_scan_limit' },
    });
    const results = await run(
      Array.from({ length: 41 }, (_, n) =>
        mention({ description: `precision cutter ${n}` }),
      ),
    );
    expect(results[0]).toMatchObject({
      matchedProductId: null,
      matching: { reason: 'fuzzy_scan_limit', retrievedRows: 100 },
    });
    expect(results[10]).toMatchObject({
      matching: { reason: 'message_row_limit' },
    });
    expect(results[40]).toMatchObject({
      matching: { reason: 'mention_limit' },
    });
    expect(
      await base.catalogProduct.count({ where: { tenantId: tenantIds[0] } }),
    ).toBe(100);
  });
  it('reuses real fuzzy groups and keeps literal suppression independent of the fact', async () => {
    const a = await create();
    const original = mention({
      sku: 'IGNORE [A.*]',
      description: 'precision cutter',
    });
    const results = await run(
      [
        original,
        mention({ description: 'precision cutter' }),
        mention({ description: 'PRECISION CUTTER' }),
      ],
      { ...policy, falseSkuPatterns: ['[a.*]'] },
    );
    expect(results[0]).toMatchObject({
      ...original,
      matchedProductId: null,
      matching: { outcome: 'suppressed' },
    });
    expect(results.slice(1).map((result) => result.matchedProductId)).toEqual([
      a.id,
      a.id,
    ]);
    expect(
      await base.catalogProduct.count({ where: { tenantId: tenantIds[0] } }),
    ).toBe(1);
  });
  it('enforces an actual <=1s PostgreSQL statement timeout and recovers without mutations', async () => {
    await create();
    let release!: () => void;
    let acquired!: () => void;
    const lockReady = new Promise<void>((resolve) => {
      acquired = resolve;
    });
    const unlocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const blocker = base.$transaction(
      async (tx) => {
        await tx.$executeRaw`LOCK TABLE catalog_products IN ACCESS EXCLUSIVE MODE`;
        acquired();
        await unlocked;
      },
      { timeout: 10_000 },
    );
    await lockReady;
    const started = Date.now();
    try {
      const [result] = await run([
        mention({ description: 'precision cutter' }),
      ]);
      expect(result).toMatchObject({
        matchStatus: 'not_found',
        matchedProductId: null,
        matching: { outcome: 'unknown', reason: 'query_timeout' },
      });
      expect(Date.now() - started).toBeLessThan(2500);
    } finally {
      release();
      await blocker;
    }
    expect(
      (await run([mention({ description: 'precision cutter' })]))[0]!
        .matchStatus,
    ).toBe('matched');
    expect(
      await base.catalogProduct.count({ where: { tenantId: tenantIds[0] } }),
    ).toBe(1);
  });
});
