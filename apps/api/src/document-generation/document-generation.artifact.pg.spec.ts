import { createHash, randomUUID } from 'node:crypto';
import { PrismaService } from '../database/prisma.service';

jest.setTimeout(60_000);

const testPostgresUrl = process.env.TEST_POSTGRES_URL;
const describePostgres = testPostgresUrl ? describe : describe.skip;

describePostgres('generated document PostgreSQL artifact guards', () => {
  const tenantId = `u15-document-artifact-${randomUUID()}`;
  const tenantContext = { getTenantId: () => tenantId };
  let prisma: PrismaService;

  function artifactData(overrides: Record<string, unknown> = {}) {
    const pdf = Buffer.from('%PDF-1.7\nU15 immutable artifact\n%%EOF');
    return {
      id: randomUUID(),
      tenantId,
      entityType: 'quotation',
      entityId: randomUUID(),
      documentType: 'quotation',
      language: 'en',
      version: 1,
      title: 'QT U15/R1 (EN) v1',
      htmlContent: '<p>U15 immutable artifact</p>',
      sendStatus: 'created',
      createdByLogin: 'u15-artifact@example.test',
      documentLanguageSource: 'user_selected',
      legalSnapshotJson: { generatedBy: 'u15-artifact@example.test' },
      sourceRevisionId: 'revision-1',
      sourceRevisionNo: 1,
      renderSnapshotJson: { referenceNo: 'QT-U15', revisionNo: 1 },
      pdfContent: new Uint8Array(pdf),
      artifactSha256: createHash('sha256').update(pdf).digest('hex'),
      artifactSize: pdf.length,
      ...overrides,
    };
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = testPostgresUrl;
    process.env.DATABASE_AUTO_CONNECT = 'true';
    prisma = new PrismaService(tenantContext as never);
    await prisma.connectIfConfigured();
  });

  afterAll(async () => {
    await prisma.docGeneratedDocument.deleteMany({ where: { tenantId } });
    await prisma.$disconnect();
  });

  it('rejects partial or corrupt artifacts at the database boundary', async () => {
    await expect(
      prisma.docGeneratedDocument.create({
        data: artifactData({ artifactSize: 1 }),
      }),
    ).rejects.toThrow(/size does not match/i);

    await expect(
      prisma.docGeneratedDocument.create({
        data: artifactData({ artifactSha256: '0'.repeat(64) }),
      }),
    ).rejects.toThrow(/hash does not match/i);

    await expect(
      prisma.docGeneratedDocument.create({
        data: artifactData({ renderSnapshotJson: null }),
      }),
    ).rejects.toThrow(/requires snapshot, hash, and size/i);
  });

  it('keeps artifact identity immutable while allowing the sent transition', async () => {
    const created = await prisma.docGeneratedDocument.create({
      data: artifactData(),
    });

    await expect(
      prisma.docGeneratedDocument.update({
        where: { id: created.id },
        data: { title: 'Mutated title' },
      }),
    ).rejects.toThrow(/artifact is immutable/i);

    const sentAt = new Date('2026-07-14T12:00:00.000Z');
    const sent = await prisma.docGeneratedDocument.update({
      where: { id: created.id },
      data: { sendStatus: 'sent', sentAt },
    });

    expect(sent.sendStatus).toBe('sent');
    expect(sent.sentAt).toEqual(sentAt);
    expect(sent.artifactSha256).toBe(created.artifactSha256);
  });

  it('permits duplicate legacy HTML versions but rejects duplicate PDF versions', async () => {
    const legacyEntityId = randomUUID();
    const legacyBase = {
      tenantId,
      entityType: 'quotation',
      entityId: legacyEntityId,
      documentType: 'quotation',
      language: 'en',
      version: 1,
      title: 'Legacy HTML quotation',
      htmlContent: '<p>Legacy</p>',
      createdByLogin: 'legacy@example.test',
    };
    await prisma.docGeneratedDocument.create({
      data: { id: randomUUID(), ...legacyBase },
    });
    await prisma.docGeneratedDocument.create({
      data: { id: randomUUID(), ...legacyBase },
    });

    const pdf = artifactData({ entityId: legacyEntityId, version: 1 });
    await prisma.docGeneratedDocument.create({ data: pdf });
    await expect(
      prisma.docGeneratedDocument.create({
        data: artifactData({ entityId: legacyEntityId, version: 1 }),
      }),
    ).rejects.toThrow();
  });
});
