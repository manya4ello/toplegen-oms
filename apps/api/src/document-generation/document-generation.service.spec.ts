import { Test, TestingModule } from '@nestjs/testing';
import { ConflictException, NotFoundException } from '@nestjs/common';
import { DocumentGenerationService } from './document-generation.service';
import { PrismaService } from '../database/prisma.service';
import { QuotationsService } from '../quotations/quotations.service';
import { SalesOrdersService } from '../sales-orders/sales-orders.service';
import { LogisticsService } from '../logistics/logistics.service';
import { AuditService } from '../users/audit.service';
import { SettingsService } from '../settings/settings.service';
import { TenantContextService } from '../common/tenant-context.service';
import { LanguagePolicyService } from './language-policy.service';
import { DocumentPdfRenderer } from './document-pdf.renderer';
import { VatService } from '../vat/vat.service';
import { DEFAULT_TEMPLATES } from './default-templates';
import type { AuthUser } from '../auth/auth.types';
import type { DocumentLanguage, DocumentType, GenerateDocumentRequest } from './document-generation.types';

// ── Mock providers ─────────────────────────────────────────────────────────────

const mockPrisma = {
  connectionEnabled: false,
  connectIfConfigured: jest.fn().mockResolvedValue(false),
  salesQuotation: {
    findFirstOrThrow: jest.fn().mockResolvedValue({ participantsVersion: 0 }),
    findFirst: jest.fn().mockResolvedValue({ participantsVersion: 0 }),
  },
  $queryRaw: jest.fn().mockResolvedValue([]),
  docGeneratedDocument: {
    create: jest.fn(),
    findMany: jest.fn().mockResolvedValue([]),
    findFirst: jest.fn().mockResolvedValue(null),
    updateMany: jest.fn().mockResolvedValue({ count: 1 }),
  },
  docDocumentTemplate: {
    findMany: jest.fn().mockResolvedValue([]),
  },
  $transaction: jest.fn(),
};

const mockPdfRenderer = {
  render: jest.fn().mockResolvedValue(Buffer.from('%PDF- mock artifact %%EOF')),
};

const mockAudit = { recordEvent: jest.fn().mockResolvedValue(undefined) };

const mockTenantContext = { getTenantId: jest.fn(() => 'default') };

const mockSettings = {
  getCompanySettings: jest.fn().mockResolvedValue({
    name: 'Test Company Ltd',
    address: '123 Test Street',
    phone: '+1234567890',
    email: 'company@test.com',
    taxId: 'TAX-001',
    bankDetails: 'Bank: Test Bank',
    accentColor: '#0f172a',
    font: 'inter',
    stampUrl: null,
    signatoryName: 'John Doe',
    signatoryTitle: 'Director',
    logoUrl: null,
    defaultDocumentLanguage: null,
  }),
};

const mockLanguagePolicy = {
  resolveDocumentLanguage: jest.fn().mockResolvedValue({
    language: 'en' as DocumentLanguage,
    source: 'user_selected',
  }),
};

const mockVat = {
  getDefaultForCountry: jest.fn().mockResolvedValue(null),
  calculate: jest.fn().mockReturnValue({ net: 100, vat: 0, gross: 100 }),
};

// Helper to build a minimal quotation workspace
function makeQuotationWorkspace(overrides: Record<string, unknown> = {}) {
  return {
    quotation: {
      id: 'qt-1',
      quotationNo: 'QT-001',
      requesterCompanyId: null,
      requesterCompanyName: 'Customer Corp',
      linkedRfqNo: null,
      notes: '',
      ...overrides,
    },
    currentRevisionSnapshotHash: 'b'.repeat(64),
    currentRevision: {
      revisionId: 'rev-1',
      revisionNo: 1,
      currencyCode: 'USD',
      subtotal: '1000.00',
      totalAmount: '1000.00',
      validUntil: '2026-12-31',
      incoterm: 'EXW',
      paymentTerms: 'Net 30',
      lines: [
        {
          id: 'line-1',
          productName: 'Widget A',
          requestedText: '',
          quantity: 10,
          uom: 'pcs',
          unitPrice: 100,
          lineTotal: 1000,
        },
      ],
    },
  };
}

// Helper to build a minimal sales order workspace
function makeSalesOrderWorkspace() {
  return {
    order: {
      id: 'so-1',
      orderNo: 'SO-001',
      companyId: null,
      customerCompanyName: 'Customer Corp',
      currencyCode: 'USD',
      totalAmount: '500.00',
      paymentTerms: 'Net 30',
      incoterm: 'EXW',
      linkedRfqNo: null,
      linkedQuotationId: null,
    },
    lines: [
      {
        productName: 'Part X',
        requestedText: '',
        quantity: 5,
        uom: 'pcs',
        unitPrice: 100,
        lineTotal: 500,
      },
    ],
    linkedQuotation: null,
  };
}

// Helper to build a minimal shipment workspace
function makeShipmentWorkspace() {
  return {
    shipment: {
      id: 'ship-1',
      shipmentNo: 'SHIP-001',
      mode: 'air',
      carrierName: 'FedEx',
      fromLocation: 'Tel Aviv',
      toLocation: 'Moscow',
      trackingRef: 'TRK-123',
      etaDate: '2026-02-15',
      billOfLadingNo: 'BOL-42',
      vesselName: null,
      voyageNo: null,
      portOfLoading: null,
      portOfDischarge: null,
      containerNo: null,
      awbNo: 'AWB-42',
      airline: 'Test Air',
      departureAirport: 'TLV',
      arrivalAirport: 'SVO',
    },
    loads: [
      {
        loadRef: 'LOAD-1',
        productId: 'prod-1',
        productName: 'Box A',
        description: '',
        quantity: 2,
        uom: 'boxes',
      },
    ],
    linkedSalesOrder: {
      orderNo: 'SO-001',
      customerCompanyName: 'Customer Corp',
    },
    packaging: [],
  };
}

const mockQuotationsService = {
  reloadFromDb: jest.fn().mockResolvedValue(undefined),
  getQuotationWorkspace: jest.fn().mockResolvedValue(makeQuotationWorkspace()),
  updateDocumentLegalStatus: jest.fn().mockResolvedValue(undefined),
};

const mockSalesOrdersService = {
  getSalesOrderWorkspace: jest.fn().mockResolvedValue(makeSalesOrderWorkspace()),
  updateDocumentLegalStatus: jest.fn().mockResolvedValue(undefined),
};

const mockLogisticsService = {
  getShipmentWorkspace: jest.fn().mockResolvedValue(makeShipmentWorkspace()),
};

// ── Helpers ────────────────────────────────────────────────────────────────────

function makeActor(overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    id: 'actor-1',
    login: 'admin@test.com',
    displayName: 'Admin',
    role: 'admin',
    tenantId: 'default',
    ...overrides,
  } as AuthUser;
}

function makeDocReq(overrides: Partial<GenerateDocumentRequest> = {}): GenerateDocumentRequest {
  return {
    documentType: 'quotation' as DocumentType,
    language: 'en' as DocumentLanguage,
    ...overrides,
  };
}

function makePersistedDocumentRow(
  overrides: Record<string, unknown> = {},
) {
  return {
    id: '7c2305fd-cb5f-45c2-9ed5-e8a378930180',
    tenantId: 'default',
    entityType: 'quotation',
    entityId: 'qt-archived',
    documentType: 'quotation',
    language: 'en',
    version: 1,
    title: 'Archived quotation',
    htmlContent: '<p>Archived quotation</p>',
    sendStatus: 'created',
    sentAt: null,
    createdByLogin: 'sales@example.test',
    documentLanguageSource: 'user_selected',
    legalSnapshotJson: null,
    sourceRevisionId: 'revision-archived',
    sourceRevisionNo: 1,
    renderSnapshotJson: null,
    pdfContent: Buffer.from('%PDF- archived %%EOF'),
    artifactSha256: 'b'.repeat(64),
    artifactSize: 20,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    ...overrides,
  };
}

// ── Tests ──────────────────────────────────────────────────────────────────────

describe('DocumentGenerationService', () => {
  let service: DocumentGenerationService;

  beforeEach(async () => {
    jest.clearAllMocks();
    mockPrisma.connectionEnabled = false;
    mockTenantContext.getTenantId.mockReset().mockReturnValue('default');
    mockPrisma.connectIfConfigured.mockResolvedValue(false);
    mockPrisma.salesQuotation.findFirstOrThrow.mockReset().mockResolvedValue({ participantsVersion: 0 });
    mockPrisma.salesQuotation.findFirst.mockReset().mockResolvedValue({ participantsVersion: 0 });
    mockPrisma.$queryRaw.mockReset().mockResolvedValue([]);
    mockQuotationsService.reloadFromDb.mockReset().mockResolvedValue(undefined);
    mockPrisma.docGeneratedDocument.findMany.mockResolvedValue([]);
    mockPrisma.docGeneratedDocument.findFirst.mockResolvedValue(null);
    mockPrisma.docGeneratedDocument.create.mockResolvedValue({});
    mockPrisma.docGeneratedDocument.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.docDocumentTemplate.findMany.mockResolvedValue([]);
    mockPrisma.$transaction.mockImplementation(
      async (callback: (tx: typeof mockPrisma) => Promise<unknown>) =>
        callback(mockPrisma),
    );
    mockPdfRenderer.render.mockResolvedValue(
      Buffer.from('%PDF- mock artifact %%EOF'),
    );

    // Reset workspace mocks to fresh defaults
    mockQuotationsService.getQuotationWorkspace.mockResolvedValue(makeQuotationWorkspace());
    mockSalesOrdersService.getSalesOrderWorkspace.mockResolvedValue(makeSalesOrderWorkspace());
    mockLogisticsService.getShipmentWorkspace.mockResolvedValue(makeShipmentWorkspace());
    mockLanguagePolicy.resolveDocumentLanguage.mockResolvedValue({
      language: 'en' as DocumentLanguage,
      source: 'user_selected',
    });

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        DocumentGenerationService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: QuotationsService, useValue: mockQuotationsService },
        { provide: SalesOrdersService, useValue: mockSalesOrdersService },
        { provide: LogisticsService, useValue: mockLogisticsService },
        { provide: AuditService, useValue: mockAudit },
        { provide: SettingsService, useValue: mockSettings },
        { provide: TenantContextService, useValue: mockTenantContext },
        { provide: LanguagePolicyService, useValue: mockLanguagePolicy },
        { provide: VatService, useValue: mockVat },
        { provide: DocumentPdfRenderer, useValue: mockPdfRenderer },
      ],
    }).compile();

    service = module.get<DocumentGenerationService>(DocumentGenerationService);
    await service.onModuleInit();
  });

  // ── generateDocument — quotation ───────────────────────────────────────────

  describe('generateDocument (quotation)', () => {
    it('preserves mixed row order in both HTML template data and the immutable PDF snapshot', async () => {
      const workspace = makeQuotationWorkspace();
      workspace.currentRevision.lines[0] = {
        ...workspace.currentRevision.lines[0],
        id: 'line-1',
        unitPrice: 'EUR 800.00',
        lineTotal: 'EUR 2400.00',
      };
      workspace.currentRevision.currencyCode = 'EUR';
      workspace.currentRevision.subtotal = 'EUR 2400.00';
      workspace.currentRevision.totalAmount = 'EUR 2400.00';
      workspace.currentRevision.layoutRows = [
        { id: 'section-1', type: 'section', text: 'Primary equipment' },
        { type: 'product', lineId: 'line-1' },
        { id: 'note-1', type: 'note', text: 'Install before commissioning' },
      ];
      mockQuotationsService.getQuotationWorkspace.mockResolvedValue(workspace);

      const doc = await service.generateDocument(
        'quotation',
        'qt-layout',
        makeDocReq({ language: 'en' }),
        makeActor(),
      );

      expect(doc.htmlContent.indexOf('Primary equipment')).toBeLessThan(
        doc.htmlContent.indexOf('Widget A'),
      );
      expect(doc.htmlContent.indexOf('Widget A')).toBeLessThan(
        doc.htmlContent.indexOf('Install before commissioning'),
      );
      expect(doc.htmlContent).not.toContain('EUR EUR');
      expect(mockPdfRenderer.render).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          subtotal: 'EUR 2400.00',
          totalAmount: undefined,
          details: [{ label: 'VAT', value: 'Not determined' }],
          sourceRevisionSnapshotHash: 'b'.repeat(64),
          layoutRows: [
            expect.objectContaining({ type: 'section', text: 'Primary equipment' }),
            expect.objectContaining({
              type: 'product',
              lineNo: 1,
              unitPrice: 'EUR 800.00',
              lineTotal: 'EUR 2400.00',
            }),
            expect.objectContaining({
              type: 'note',
              text: 'Install before commissioning',
            }),
          ],
        }),
      );
      expect(doc.legalSnapshotJson?.sourceRevisionSnapshotHash).toBe(
        'b'.repeat(64),
      );
    });

    it('prints not-offered RFQ demand with its reason but never as a priced line', async () => {
      const workspace = makeQuotationWorkspace();
      mockQuotationsService.getQuotationWorkspace.mockResolvedValue({
        ...workspace,
        currentRevision: {
          ...workspace.currentRevision,
          notOfferedLines: [{
            rfqLineId: 'rfq-line-2',
            requestedText: 'Optional Widget B',
            reason: 'Unavailable for this offer',
          }],
        },
      });

      const doc = await service.generateDocument(
        'quotation', 'qt-not-offered', makeDocReq({ language: 'en' }), makeActor(),
      );

      expect(doc.htmlContent).toContain('Items not offered');
      expect(doc.htmlContent).toContain('Optional Widget B');
      expect(doc.htmlContent).toContain('Unavailable for this offer');
      expect(mockPdfRenderer.render).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          lines: [expect.objectContaining({ description: 'Widget A' })],
          layoutRows: expect.arrayContaining([
            expect.objectContaining({ type: 'section', text: 'Items not offered' }),
            expect.objectContaining({
              type: 'note',
              text: 'Optional Widget B — Reason: Unavailable for this offer',
            }),
          ]),
        }),
      );
    });

    it.each([
      ['omitted product projection', []],
      [
        'duplicate product projection',
        [
          { type: 'product', lineId: 'line-1' },
          { type: 'product', lineId: 'line-1' },
        ],
      ],
    ])('rejects a corrupt explicit quotation layout: %s', async (_label, layoutRows) => {
      const workspace = makeQuotationWorkspace();
      workspace.currentRevision.layoutRows = layoutRows as never;
      mockQuotationsService.getQuotationWorkspace.mockResolvedValue(workspace);

      await expect(
        service.generateDocument(
          'quotation',
          'qt-corrupt-layout',
          makeDocReq({ language: 'en' }),
          makeActor(),
        ),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(mockPdfRenderer.render).not.toHaveBeenCalled();
    });

    it('returns a GeneratedDocument with correct entityType and entityId', async () => {
      const doc = await service.generateDocument('quotation', 'qt-1', makeDocReq(), makeActor());
      expect(doc.entityType).toBe('quotation');
      expect(doc.entityId).toBe('qt-1');
    });

    it('does not throw for valid quotation inputs', async () => {
      await expect(
        service.generateDocument('quotation', 'qt-1', makeDocReq(), makeActor()),
      ).resolves.not.toThrow();
    });

    it('generates HTML content that is a non-empty string', async () => {
      const doc = await service.generateDocument('quotation', 'qt-1', makeDocReq(), makeActor());
      expect(typeof doc.htmlContent).toBe('string');
      expect(doc.htmlContent.length).toBeGreaterThan(0);
    });

    it('sets sendStatus to "created" on a new document', async () => {
      const doc = await service.generateDocument('quotation', 'qt-1', makeDocReq(), makeActor());
      expect(doc.sendStatus).toBe('created');
    });

    it('uses a PostgreSQL-compatible UUID for the durable document id', async () => {
      const doc = await service.generateDocument('quotation', 'qt-1', makeDocReq(), makeActor());
      expect(doc.id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
      );
    });

    it('does not expose a generated document when its database write fails', async () => {
      mockPrisma.connectionEnabled = true;
      mockPrisma.docGeneratedDocument.create.mockRejectedValue(
        new Error('database unavailable'),
      );

      await expect(
        service.generateDocument('quotation', 'qt-persist-fail', makeDocReq(), makeActor()),
      ).rejects.toThrow('database unavailable');

      expect(
        await service.listGeneratedDocuments('quotation', 'qt-persist-fail'),
      ).toHaveLength(0);
    });

    it('does not persist or expose a document when PDF rendering fails', async () => {
      mockPrisma.connectionEnabled = true;
      mockPdfRenderer.render.mockRejectedValueOnce(
        new Error('renderer unavailable'),
      );

      await expect(
        service.generateDocument(
          'quotation',
          'qt-render-fail',
          makeDocReq(),
          makeActor(),
        ),
      ).rejects.toThrow('renderer unavailable');

      expect(mockPrisma.docGeneratedDocument.create).not.toHaveBeenCalled();
      expect(
        await service.listGeneratedDocuments('quotation', 'qt-render-fail'),
      ).toHaveLength(0);
    });

    it('sets version=1 for the first document', async () => {
      const doc = await service.generateDocument('quotation', 'qt-1', makeDocReq(), makeActor());
      expect(doc.version).toBe(1);
    });

    it('increments version for subsequent documents with same key', async () => {
      await service.generateDocument('quotation', 'qt-1', makeDocReq({ language: 'en' }), makeActor());
      const second = await service.generateDocument('quotation', 'qt-1', makeDocReq({ language: 'en' }), makeActor());
      expect(second.version).toBe(2);
    });

    it('records an audit event after document generation', async () => {
      await service.generateDocument('quotation', 'qt-1', makeDocReq(), makeActor());
      expect(mockAudit.recordEvent).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'document.generated' }),
      );
    });

    it('stores the legalSnapshot with ourCompany.name from settings', async () => {
      const doc = await service.generateDocument('quotation', 'qt-1', makeDocReq(), makeActor());
      expect(doc.legalSnapshotJson?.ourCompany.name).toBe('Test Company Ltd');
    });

    it('stores the legalSnapshot with counterparty name from quotation', async () => {
      const doc = await service.generateDocument('quotation', 'qt-1', makeDocReq(), makeActor());
      expect(doc.legalSnapshotJson?.counterparty?.legalName).toBe('Customer Corp');
    });

    it('binds the PDF artifact to the exact quotation revision', async () => {
      const doc = await service.generateDocument(
        'quotation',
        'qt-1',
        makeDocReq(),
        makeActor(),
      );

      expect(doc.sourceRevisionId).toBe('rev-1');
      expect(doc.sourceRevisionNo).toBe(1);
      expect(doc.artifactSha256).toMatch(/^[0-9a-f]{64}$/);
      expect(doc.artifactSize).toBeGreaterThan(0);
      expect(mockPdfRenderer.render).toHaveBeenCalledWith(
        expect.stringContaining('QT-001/R1'),
        expect.objectContaining({ referenceNo: 'QT-001', revisionNo: 1 }),
      );
    });

    it('persists the immutable PDF bytes and render snapshot before returning', async () => {
      mockPrisma.connectionEnabled = true;

      const doc = await service.generateDocument(
        'quotation',
        'qt-durable',
        makeDocReq(),
        makeActor(),
      );

      expect(mockPrisma.docGeneratedDocument.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          id: doc.id,
          sourceRevisionId: 'rev-1',
          sourceRevisionNo: 1,
          pdfContent: expect.any(Uint8Array),
          renderSnapshotJson: expect.objectContaining({
            referenceNo: 'QT-001',
            revisionNo: 1,
          }),
          artifactSha256: doc.artifactSha256,
          artifactSize: doc.artifactSize,
        }),
      });
    });

    it('rejects a public quotation render whose context became stale, then generates from a fresh context', async () => {
      mockPrisma.connectionEnabled = true;
      let persistedVersion = 0;
      mockPrisma.salesQuotation.findFirstOrThrow.mockImplementation(async () => ({ participantsVersion: persistedVersion }));
      mockPrisma.salesQuotation.findFirst.mockImplementation(async () => ({ participantsVersion: persistedVersion }));
      mockQuotationsService.getQuotationWorkspace.mockImplementationOnce(async () => {
        const staleContext = makeQuotationWorkspace({ notes: 'OLD PRIVATE TEXT' });
        // Erasure commits after generation captured its version/context, before
        // the artifact transaction acquires the quotation row lock.
        persistedVersion = 1;
        return staleContext;
      });

      await expect(service.generateDocument('quotation', 'qt-version-fence', makeDocReq(), makeActor())).rejects.toThrow('Quotation changed; regenerate document');
      expect(mockPrisma.$queryRaw).toHaveBeenCalledTimes(1);
      expect(mockPdfRenderer.render).not.toHaveBeenCalled();
      expect(mockPrisma.docGeneratedDocument.create).not.toHaveBeenCalled();
      expect(mockAudit.recordEvent).not.toHaveBeenCalled();
      expect(mockQuotationsService.reloadFromDb.mock.invocationCallOrder[0]).toBeLessThan(mockQuotationsService.getQuotationWorkspace.mock.invocationCallOrder[0]!);

      const freshContext = makeQuotationWorkspace({ notes: '[Erased]' });
      freshContext.currentRevision.lines[0]!.productName = 'Fresh post-erasure item';
      mockQuotationsService.getQuotationWorkspace.mockResolvedValue(freshContext);
      const generated = await service.generateDocument('quotation', 'qt-version-fence', makeDocReq(), makeActor());
      expect(generated.htmlContent).not.toContain('OLD PRIVATE TEXT');
      expect(mockPdfRenderer.render).toHaveBeenCalledTimes(1);
      expect(mockPdfRenderer.render).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
        lines: [expect.objectContaining({ description: 'Fresh post-erasure item' })],
      }));
      expect(mockPrisma.docGeneratedDocument.create).toHaveBeenCalledTimes(1);
      expect(mockPrisma.docGeneratedDocument.create).toHaveBeenCalledWith({ data: expect.objectContaining({
        id: generated.id, pdfContent: expect.any(Uint8Array), artifactSha256: generated.artifactSha256,
      }) });
    });

    it('retries a serializable version-allocation conflict before publishing the artifact', async () => {
      mockPrisma.connectionEnabled = true;
      mockPrisma.$transaction.mockRejectedValueOnce(
        Object.assign(new Error('serialization conflict'), { code: 'P2034' }),
      );

      const doc = await service.generateDocument(
        'quotation',
        'qt-version-race',
        makeDocReq(),
        makeActor(),
      );

      expect(doc.version).toBe(1);
      expect(mockPrisma.$transaction).toHaveBeenCalledTimes(2);
      expect(mockPrisma.docGeneratedDocument.create).toHaveBeenCalledTimes(1);
    });

    it('includes the invoice VAT breakdown and gross total in the PDF snapshot', async () => {
      mockLanguagePolicy.resolveDocumentLanguage.mockResolvedValue({
        language: 'ru' as DocumentLanguage,
        source: 'user_selected',
      });
      jest
        .spyOn(
          service as unknown as {
            resolveVatData: () => Promise<Record<string, unknown>>;
          },
          'resolveVatData',
        )
        .mockResolvedValue({
          vatLabel: 'VAT 18%',
          vatAmount: '180.00',
          subtotal: '1000.00',
          grandTotal: '1180.00',
        });

      await service.generateDocument(
        'quotation',
        'qt-invoice',
        makeDocReq({ documentType: 'invoice', language: 'ru' }),
        makeActor(),
      );

      expect(mockPdfRenderer.render).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          details: [{ label: 'VAT 18%', value: 'USD 180.00' }],
          subtotal: 'USD 1000.00',
          totalAmount: 'USD 1180.00',
        }),
      );
    });

    it.each([
      ['domestic', 18, 'VAT 18%', 'USD 179.10', 'USD 1174.10', 'VAT 18% · seller and buyer in the same country', 'en'],
      ['export', 0, 'Export 0%', 'USD 0.00', 'USD 995.00', 'VAT 0% · export, zero-rated', 'en'],
      ['counterparty_rule', 5, 'Customer VAT 5%', 'USD 49.75', 'USD 1044.75', 'VAT 5% · the customer’s own rule', 'en'],
      ['rule_override', 17, 'Saved VAT 17%', 'USD 169.15', 'USD 1164.15', 'VAT 17% · rule chosen for this quotation', 'en'],
      ['rule_override', 17, 'Standard', 'USD 169.15', 'USD 1164.15', 'VAT 17% · rule chosen for this quotation', 'en'],
      ['rule_override', 18, 'VAT 17%', 'USD 179.10', 'USD 1174.10', 'VAT 18% · rule chosen for this quotation', 'en'],
      ['domestic', 18, 'НДС 18%', 'USD 179.10', 'USD 1174.10', 'НДС 18% · продавец и покупатель в одной стране', 'ru'],
      ['export', 0, 'Экспорт 0%', 'USD 0.00', 'USD 995.00', 'НДС 0% · экспорт, ставка 0%', 'ru'],
      ['domestic', 18, 'מע״מ 18%', 'USD 179.10', 'USD 1174.10', 'מע״מ 18% · המוכר והקונה באותה מדינה', 'he'],
      ['export', 0, 'יצוא 0%', 'USD 0.00', 'USD 995.00', 'מע״מ 0% · יצוא, שיעור אפס', 'he'],
    ] as const)('FEAT-138/141 pins %s at %s%% despite rule label %s in HTML and PDF without changing the revision', async (basis, ratePct, label, amount, payable, pdfLabel, language) => {
      const workspace = makeQuotationWorkspace();
      workspace.currentRevision.subtotal = 'USD 995.00';
      workspace.currentRevision.totalAmount = 'USD 995.00';
      Object.assign(workspace.currentRevision, { vat: {
        basis, ratePct, label, ruleId: 'saved-vat-rule', resolvedAt: '2026-09-23T00:00:00.000Z',
      } });
      const original = JSON.stringify(workspace);
      mockLanguagePolicy.resolveDocumentLanguage.mockResolvedValue({ language, source: 'user_selected' });
      mockQuotationsService.getQuotationWorkspace.mockResolvedValue(workspace);

      const document = await service.generateDocument('quotation', 'qt-vat', makeDocReq({ language }), makeActor());

      expect(document.htmlContent).toContain(`<span>${label}</span><span>${amount}</span>`);
      expect(document.htmlContent).toContain('class="totals-row grand"');
      expect(document.htmlContent).toContain(`<span>${payable}</span>`);
      expect(mockPdfRenderer.render).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
        details: [{ label: pdfLabel, value: amount }], subtotal: 'USD 995.00', totalAmount: payable,
        sourceRevisionSnapshotHash: workspace.currentRevisionSnapshotHash,
      }));
      expect(document.legalSnapshotJson?.sourceRevisionSnapshotHash).toBe(workspace.currentRevisionSnapshotHash);
      expect(JSON.stringify(workspace)).toBe(original);
      expect(mockVat.getDefaultForCountry).not.toHaveBeenCalled();
    });

    it('uses the same half-cent VAT in the quotation HTML and PDF totals', async () => {
      const workspace = makeQuotationWorkspace();
      workspace.currentRevision.subtotal = 'USD 1.25';
      workspace.currentRevision.totalAmount = 'USD 1.25';
      Object.assign(workspace.currentRevision, { vat: {
        basis: 'domestic', ratePct: 18, label: 'VAT 18%', ruleId: 'saved-vat-rule',
      } });
      mockQuotationsService.getQuotationWorkspace.mockResolvedValue(workspace);
      const document = await service.generateDocument('quotation', 'qt-vat', makeDocReq({ language: 'en' }), makeActor());
      expect(document.htmlContent).toContain('<span>USD 0.23</span>');
      expect(document.htmlContent).toContain('<span>USD 1.48</span>');
      expect(mockPdfRenderer.render.mock.calls[0][1]).toMatchObject({
        details: [expect.objectContaining({ value: 'USD 0.23' })], totalAmount: 'USD 1.48',
      });
    });

    it('FEAT-141 PDF names export even when the pinned label is blank', async () => {
      const workspace = makeQuotationWorkspace();
      workspace.currentRevision.subtotal = 'USD 995.00';
      workspace.currentRevision.totalAmount = 'USD 995.00';
      Object.assign(workspace.currentRevision, { vat: {
        basis: 'export', ratePct: 0, label: '', ruleId: null, resolvedAt: '2026-09-23T00:00:00.000Z',
      } });
      const original = JSON.stringify(workspace);
      mockQuotationsService.getQuotationWorkspace.mockResolvedValue(workspace);

      await service.generateDocument('quotation', 'qt-vat-export', makeDocReq({ language: 'en' }), makeActor());

      expect(mockPdfRenderer.render).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
        details: [{ label: 'VAT 0% · export, zero-rated', value: 'USD 0.00' }], subtotal: 'USD 995.00', totalAmount: 'USD 995.00',
        sourceRevisionSnapshotHash: workspace.currentRevisionSnapshotHash,
      }));
      expect(JSON.stringify(workspace)).toBe(original);
      expect(mockVat.getDefaultForCountry).not.toHaveBeenCalled();
    });

    it.each([
      ['en', 'VAT', 'Not determined', 'undetermined'],
      ['ru', 'НДС', 'Не определено', 'undetermined'],
      ['he', 'מע״מ', 'לא נקבע', 'undetermined'],
      ['en', 'VAT', 'Not determined', 'missing'],
      ['ru', 'НДС', 'Не определено', 'missing'],
      ['he', 'מע״מ', 'לא נקבע', 'missing'],
    ] as const)('FEAT-138 %s preview and PDF state unknown VAT (%s / %s / %s) without a payable total', async (language, vatLabel, unknownLabel, vatState) => {
      const workspace = makeQuotationWorkspace();
      workspace.currentRevision.subtotal = 'USD 995.00';
      workspace.currentRevision.totalAmount = 'USD 995.00';
      if (vatState === 'undetermined') {
        Object.assign(workspace.currentRevision, { vat: {
          basis: 'undetermined', ratePct: 0, label: '', ruleId: null, resolvedAt: '2026-09-23T00:00:00.000Z',
        } });
      }
      const original = JSON.stringify(workspace);
      mockLanguagePolicy.resolveDocumentLanguage.mockResolvedValue({ language, source: 'user_selected' });
      mockQuotationsService.getQuotationWorkspace.mockResolvedValue(workspace);

      const document = await service.generateDocument('quotation', 'qt-vat-unknown', makeDocReq({ language }), makeActor());

      expect(document.htmlContent).toContain(`<span>${vatLabel}</span><span>${unknownLabel}</span>`);
      expect(document.htmlContent).toContain('<span>USD 995.00</span>');
      expect(document.htmlContent).not.toContain('class="totals-row grand"');
      expect(document.htmlContent).not.toContain('<span>USD 0.00</span>');
      const snapshot = mockPdfRenderer.render.mock.calls[0][1] as Record<string, unknown>;
      expect(snapshot).toMatchObject({ details: [{ label: vatLabel, value: unknownLabel }], subtotal: 'USD 995.00' });
      expect(snapshot.totalAmount).toBeUndefined();
      expect(document).toMatchObject({ sendStatus: 'created', sentAt: null, sourceRevisionId: 'rev-1', sourceRevisionNo: 1 });
      expect(document.legalSnapshotJson?.sourceRevisionSnapshotHash).toBe(workspace.currentRevisionSnapshotHash);
      expect(JSON.stringify(workspace)).toBe(original);
      expect(mockVat.getDefaultForCountry).not.toHaveBeenCalled();
    });

    it.each([
      ['he', '<html lang="he" dir="rtl">'],
      ['ru', '<html lang="ru">'],
      ['en', '<html lang="en">'],
    ] as const)('declares the %s document language and direction on the persisted HTML', async (language, opening) => {
      mockLanguagePolicy.resolveDocumentLanguage.mockResolvedValue({ language, source: 'user_selected' });
      mockQuotationsService.getQuotationWorkspace.mockResolvedValue(makeQuotationWorkspace());

      const document = await service.generateDocument('quotation', 'qt-direction', makeDocReq({ language }), makeActor());

      expect(document.htmlContent).toContain(opening);
      if (language !== 'he') expect(document.htmlContent).not.toContain('dir="rtl"');
    });

    it.each(['undetermined', 'missing'] as const)('FEAT-138 preserves persisted custom quotation HTML and raw amounts for %s VAT without a payable display', async (vatState) => {
      const workspace = makeQuotationWorkspace();
      workspace.currentRevision.subtotal = '995.00';
      workspace.currentRevision.totalAmount = '995.00';
      if (vatState === 'undetermined') {
        Object.assign(workspace.currentRevision, { vat: {
          basis: 'undetermined', ratePct: 0, label: '', ruleId: null, resolvedAt: '2026-09-23T00:00:00.000Z',
        } });
      }
      const htmlContent = '<html><body>CUSTOM_MARKER <p>RAW {{subtotal}}/{{totalAmount}}</p><p>DISPLAY {{totalAmountDisplay}}</p><p>{{quotationVatLabel}}: {{quotationVatDisplay}}</p>{{#if grandTotalDisplay}}<p>PAYABLE {{grandTotalDisplay}}</p>{{/if}}</body></html>';
      const templateRow = {
        id: 'custom-quotation', documentType: 'quotation', language: 'en', name: 'Custom quotation',
        htmlContent, isDefault: false, updatedAt: new Date('2026-09-23T00:00:00.000Z'),
      };
      const original = JSON.stringify(workspace);
      mockPrisma.connectionEnabled = true;
      mockPrisma.docDocumentTemplate.findMany.mockResolvedValue([templateRow]);
      mockQuotationsService.getQuotationWorkspace.mockResolvedValue(workspace);

      const document = await service.generateDocument('quotation', 'qt-custom-vat', makeDocReq({ language: 'en' }), makeActor());

      expect(document.htmlContent).toContain('CUSTOM_MARKER');
      expect(document.htmlContent).toContain('<p>RAW 995.00/995.00</p>');
      expect(document.htmlContent).toContain('<p>DISPLAY USD 995.00</p>');
      expect(document.htmlContent).not.toContain('PAYABLE');
      expect(document.htmlContent).toContain('<p>VAT: Not determined</p>');
      expect(await service.getTemplate('quotation', 'en')).toMatchObject({ htmlContent, isDefault: false });
      expect(templateRow.htmlContent).toBe(htmlContent);
      expect(mockPrisma.docDocumentTemplate.findMany).toHaveBeenCalledWith({ where: { tenantId: 'default', isDefault: false } });
      expect(JSON.stringify(workspace)).toBe(original);
    });

    it.each(['invoice', 'specification'] as const)('FEAT-138 keeps built-in and custom %s fields unchanged for an unknown quotation source', async (documentType) => {
      const workspace = makeQuotationWorkspace();
      workspace.currentRevision.subtotal = '995.00';
      workspace.currentRevision.totalAmount = '995.00';
      Object.assign(workspace.currentRevision, { vat: {
        basis: 'undetermined', ratePct: 0, label: '', ruleId: null, resolvedAt: '2026-09-23T00:00:00.000Z',
      } });
      const original = JSON.stringify(workspace);
      mockLanguagePolicy.resolveDocumentLanguage.mockResolvedValue({ language: 'ru', source: 'user_selected' });
      mockQuotationsService.getQuotationWorkspace.mockResolvedValue(workspace);

      const builtIn = await service.generateDocument('quotation', 'qt-other-doc', makeDocReq({ documentType, language: 'ru' }), makeActor());

      expect(builtIn.htmlContent).toContain('class="totals-row grand"');
      expect(builtIn.htmlContent).toContain('<span>USD 995.00</span>');
      expect(builtIn.htmlContent).not.toContain('Не определено');
      expect(mockPdfRenderer.render.mock.calls[0][1]).toMatchObject({ subtotal: 'USD 995.00', totalAmount: 'USD 995.00' });

      await service.updateTemplate(documentType, 'ru', {
        htmlContent: '<html><body><p>LEGACY {{grandTotalDisplay}}</p><p>RAW {{subtotal}}/{{totalAmount}}</p><p>VAT {{quotationVatLabel}}/{{quotationVatDisplay}}</p>{{#if hasQuotationVat}}PINNED_VAT{{/if}}{{#if hasVat}}INVOICE_VAT{{/if}}</body></html>',
      }, makeActor());
      const custom = await service.generateDocument('quotation', 'qt-other-doc', makeDocReq({ documentType, language: 'ru' }), makeActor());

      expect(custom.htmlContent).toContain('<p>LEGACY USD 995.00</p>');
      expect(custom.htmlContent).toContain('<p>RAW 995.00/995.00</p>');
      expect(custom.htmlContent).toContain('<p>VAT /</p>');
      expect(custom.htmlContent).not.toContain('PINNED_VAT');
      expect(custom.htmlContent).not.toContain('INVOICE_VAT');
      expect(JSON.stringify(workspace)).toBe(original);
    });
  });

  // ── generateDocument — language handling ───────────────────────────────────

  describe('generateDocument — language in title', () => {
    it('uses "en" language in document title when user overrides to EN', async () => {
      mockLanguagePolicy.resolveDocumentLanguage.mockResolvedValue({
        language: 'en' as DocumentLanguage,
        source: 'user_selected',
      });
      const doc = await service.generateDocument('quotation', 'qt-1', makeDocReq({ language: 'en' }), makeActor());
      expect(doc.title).toContain('EN');
    });

    it('uses "ru" language in document title when resolved to RU', async () => {
      mockLanguagePolicy.resolveDocumentLanguage.mockResolvedValue({
        language: 'ru' as DocumentLanguage,
        source: 'tenant_default',
      });
      const doc = await service.generateDocument('quotation', 'qt-1', makeDocReq({ language: 'ru' }), makeActor());
      expect(doc.title).toContain('RU');
    });

    it('uses "he" language in document title when resolved to HE', async () => {
      mockLanguagePolicy.resolveDocumentLanguage.mockResolvedValue({
        language: 'he' as DocumentLanguage,
        source: 'user_selected',
      });
      const doc = await service.generateDocument('quotation', 'qt-1', makeDocReq({ language: 'he' }), makeActor());
      expect(doc.title).toContain('HE');
    });

    it('stores correct documentLanguageSource from policy resolver', async () => {
      mockLanguagePolicy.resolveDocumentLanguage.mockResolvedValue({
        language: 'ru' as DocumentLanguage,
        source: 'counterparty',
      });
      const doc = await service.generateDocument('quotation', 'qt-1', makeDocReq(), makeActor());
      expect(doc.documentLanguageSource).toBe('counterparty');
    });
  });

  // ── generateDocument — unknown entity type ─────────────────────────────────

  describe('generateDocument — unsupported entity type', () => {
    it('throws NotFoundException for an unknown entityType', async () => {
      await expect(
        service.generateDocument('unknown_entity', 'id-1', makeDocReq(), makeActor()),
      ).rejects.toThrow(NotFoundException);
    });

    it('includes the entity type in the error message', async () => {
      await expect(
        service.generateDocument('purchase_order', 'id-1', makeDocReq(), makeActor()),
      ).rejects.toThrow('purchase_order');
    });
  });

  // ── generateDocument — sales_order ─────────────────────────────────────────

  describe('generateDocument (sales_order)', () => {
    it('returns a document for sales_order entity type', async () => {
      const doc = await service.generateDocument(
        'sales_order',
        'so-1',
        makeDocReq({ documentType: 'sales_order' }),
        makeActor(),
      );
      expect(doc.entityType).toBe('sales_order');
      expect(doc.entityId).toBe('so-1');
    });

    it('does not throw for valid sales_order inputs', async () => {
      await expect(
        service.generateDocument('sales_order', 'so-1', makeDocReq({ documentType: 'sales_order' }), makeActor()),
      ).resolves.not.toThrow();
    });

    it('generates non-empty HTML for sales_order', async () => {
      const doc = await service.generateDocument(
        'sales_order',
        'so-1',
        makeDocReq({ documentType: 'sales_order' }),
        makeActor(),
      );
      expect(doc.htmlContent.length).toBeGreaterThan(0);
    });
  });

  // ── generateDocument — shipment ────────────────────────────────────────────

  describe('generateDocument (shipment)', () => {
    it('returns a document for shipment entity type', async () => {
      const doc = await service.generateDocument(
        'shipment',
        'ship-1',
        makeDocReq({ documentType: 'shipment' }),
        makeActor(),
      );
      expect(doc.entityType).toBe('shipment');
    });

    it('preserves transport, route, tracking, AWB and airport details in the PDF snapshot', async () => {
      await service.generateDocument(
        'shipment',
        'ship-1',
        makeDocReq({ documentType: 'shipment' }),
        makeActor(),
      );

      expect(mockPdfRenderer.render).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          details: expect.arrayContaining([
            { label: 'Transport mode', value: 'air' },
            { label: 'From', value: 'Tel Aviv' },
            { label: 'To', value: 'Moscow' },
            { label: 'Tracking', value: 'TRK-123' },
            { label: 'Air waybill', value: 'AWB-42' },
            { label: 'Departure airport', value: 'TLV' },
            { label: 'Arrival airport', value: 'SVO' },
          ]),
        }),
      );
    });
  });

  // ── getTemplate ────────────────────────────────────────────────────────────

  describe('getTemplate', () => {
    it('returns a template for a known documentType/language pair', async () => {
      // Pick the first available default template
      const first = DEFAULT_TEMPLATES[0];
      if (!first) return; // guard for empty array (should not happen)
      const template = await service.getTemplate(first.documentType, first.language);
      expect(template).toBeDefined();
      expect(template.documentType).toBe(first.documentType);
      expect(template.language).toBe(first.language);
    });

    it('returns template with non-empty htmlContent', async () => {
      const first = DEFAULT_TEMPLATES[0];
      if (!first) return;
      const template = await service.getTemplate(first.documentType, first.language);
      expect(template.htmlContent.length).toBeGreaterThan(0);
    });

    it('throws NotFoundException for an unknown documentType/language combination', async () => {
      await expect(
        service.getTemplate('quotation' as DocumentType, 'xx' as DocumentLanguage),
      ).rejects.toThrow(NotFoundException);
    });

    it('isDefault=true for a template with no custom override', async () => {
      const first = DEFAULT_TEMPLATES[0];
      if (!first) return;
      const template = await service.getTemplate(first.documentType, first.language);
      expect(template.isDefault).toBe(true);
    });
  });

  // ── listGeneratedDocuments ─────────────────────────────────────────────────

  describe('listGeneratedDocuments', () => {
    it('returns empty array when no documents exist for entity', async () => {
      const list = await service.listGeneratedDocuments('quotation', 'no-such-id');
      expect(list).toHaveLength(0);
    });

    it('returns generated docs after generation', async () => {
      await service.generateDocument('quotation', 'qt-99', makeDocReq(), makeActor());
      const list = await service.listGeneratedDocuments('quotation', 'qt-99');
      expect(list).toHaveLength(1);
    });

    it('does not include htmlContent in summary results', async () => {
      await service.generateDocument('quotation', 'qt-summary', makeDocReq(), makeActor());
      const list = await service.listGeneratedDocuments('quotation', 'qt-summary');
      expect((list[0] as unknown as Record<string, unknown>)['htmlContent']).toBeUndefined();
    });

    it('filters by entityType and entityId', async () => {
      await service.generateDocument('quotation', 'qt-filter', makeDocReq(), makeActor());
      expect(await service.listGeneratedDocuments('quotation', 'qt-filter')).toHaveLength(1);
      expect(await service.listGeneratedDocuments('quotation', 'other-id')).toHaveLength(0);
    });

    it('queries PostgreSQL directly instead of losing documents beyond the hot cache', async () => {
      mockPrisma.connectionEnabled = true;
      const row = makePersistedDocumentRow();
      mockPrisma.docGeneratedDocument.findMany
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([row]);

      const list = await service.listGeneratedDocuments(
        'quotation',
        'qt-archived',
      );

      expect(list).toEqual([
        expect.objectContaining({ id: row.id, entityId: 'qt-archived' }),
      ]);
      expect(mockPrisma.docGeneratedDocument.findMany).toHaveBeenLastCalledWith(
        expect.objectContaining({
          where: {
            tenantId: 'default',
            entityType: 'quotation',
            entityId: 'qt-archived',
          },
          orderBy: { createdAt: 'desc' },
          take: 200,
          select: expect.objectContaining({
            htmlContent: true,
            artifactSha256: true,
          }),
        }),
      );
    });
  });

  // ── getGeneratedDocument ───────────────────────────────────────────────────

  describe('getGeneratedDocument', () => {
    it('returns the document by ID including htmlContent', async () => {
      const generated = await service.generateDocument('quotation', 'qt-full', makeDocReq(), makeActor());
      const fetched = await service.getGeneratedDocument(generated.id);
      expect(fetched.id).toBe(generated.id);
      expect(fetched.htmlContent.length).toBeGreaterThan(0);
    });

    it('throws NotFoundException for an unknown document ID', async () => {
      await expect(service.getGeneratedDocument('no-such-doc-id')).rejects.toThrow(NotFoundException);
    });

    it('falls back to a tenant-scoped row when the document is outside the hot cache', async () => {
      mockPrisma.connectionEnabled = true;
      const row = makePersistedDocumentRow();
      mockPrisma.docGeneratedDocument.findFirst.mockResolvedValueOnce(row);

      const fetched = await service.getGeneratedDocument(row.id);

      expect(fetched).toEqual(
        expect.objectContaining({ id: row.id, sourceRevisionId: 'revision-archived' }),
      );
      expect(mockPrisma.docGeneratedDocument.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: row.id, tenantId: 'default' },
          select: expect.objectContaining({ htmlContent: true }),
        }),
      );
    });

    it('isolates concurrent tenant cache loads and binds each lookup to its tenant', async () => {
      mockPrisma.connectionEnabled = true;
      mockTenantContext.getTenantId
        .mockReturnValueOnce('tenant-a')
        .mockReturnValueOnce('tenant-b');
      const rowA = makePersistedDocumentRow({
        id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        tenantId: 'tenant-a',
        title: 'Tenant A document',
      });
      const rowB = makePersistedDocumentRow({
        id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        tenantId: 'tenant-b',
        title: 'Tenant B document',
      });
      mockPrisma.docGeneratedDocument.findMany.mockImplementation(
        async ({ where }: { where: { tenantId: string } }) => {
          if (where.tenantId === 'tenant-a') {
            await new Promise((resolve) => setTimeout(resolve, 5));
            return [rowA];
          }
          return [rowB];
        },
      );

      const [fetchedA, fetchedB] = await Promise.all([
        service.getGeneratedDocument(rowA.id),
        service.getGeneratedDocument(rowB.id),
      ]);

      expect(fetchedA.title).toBe('Tenant A document');
      expect(fetchedB.title).toBe('Tenant B document');
      expect(mockPrisma.docGeneratedDocument.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { tenantId: 'tenant-a' } }),
      );
      expect(mockPrisma.docGeneratedDocument.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { tenantId: 'tenant-b' } }),
      );
    });
  });

  describe('markAsSent', () => {
    it('requires durable quotation delivery without mutating DB, audit, or cache state', async () => {
      const row = makePersistedDocumentRow();
      mockPrisma.connectionEnabled = true;
      mockPrisma.docGeneratedDocument.findMany.mockResolvedValue([row]);

      await expect(
        service.markAsSent(row.id, makeActor()),
      ).rejects.toMatchObject({
        response: {
          code: 'QUOTATION_DELIVERY_REQUIRED',
        },
      });

      expect(mockPrisma.docGeneratedDocument.updateMany).not.toHaveBeenCalled();
      expect(mockAudit.recordEvent).not.toHaveBeenCalled();
      expect(
        mockQuotationsService.updateDocumentLegalStatus,
      ).not.toHaveBeenCalled();
      await expect(service.getGeneratedDocument(row.id)).resolves.toMatchObject({
        sendStatus: 'created',
        sentAt: null,
      });
    });
  });

  describe('getGeneratedPdf', () => {
    it('returns the exact generated PDF bytes in local fallback mode', async () => {
      const generated = await service.generateDocument(
        'quotation',
        'qt-pdf',
        makeDocReq(),
        makeActor(),
      );

      const artifact = await service.getGeneratedPdf(generated.id);
      expect(artifact.content.toString()).toBe('%PDF- mock artifact %%EOF');
      expect(artifact.fileName).toBe(`document-${generated.id}.pdf`);
    });

    it('loads tenant-scoped PDF bytes from PostgreSQL when connected', async () => {
      mockPrisma.connectionEnabled = true;
      const generated = await service.generateDocument(
        'quotation',
        'qt-pdf-db',
        makeDocReq(),
        makeActor(),
      );
      const stored = Buffer.from('%PDF- persisted %%EOF');
      mockPrisma.docGeneratedDocument.findFirst.mockResolvedValueOnce({
        pdfContent: stored,
      });

      const artifact = await service.getGeneratedPdf(generated.id);

      expect(artifact.content).toEqual(stored);
      expect(mockPrisma.docGeneratedDocument.findFirst).toHaveBeenLastCalledWith({
        where: { id: generated.id, tenantId: 'default' },
        select: { pdfContent: true },
      });
    });

    it('fails closed when a legacy row has no persisted PDF artifact', async () => {
      mockPrisma.connectionEnabled = true;
      const generated = await service.generateDocument(
        'quotation',
        'qt-pdf-missing',
        makeDocReq(),
        makeActor(),
      );
      mockPrisma.docGeneratedDocument.findFirst.mockResolvedValueOnce({
        pdfContent: null,
      });

      await expect(service.getGeneratedPdf(generated.id)).rejects.toThrow(
        'Generated PDF artifact not found',
      );
    });

    it('downloads an older tenant-scoped artifact even when it is outside the hot cache', async () => {
      mockPrisma.connectionEnabled = true;
      const row = makePersistedDocumentRow();
      mockPrisma.docGeneratedDocument.findFirst
        .mockResolvedValueOnce(row)
        .mockResolvedValueOnce({ pdfContent: row.pdfContent });

      const artifact = await service.getGeneratedPdf(row.id);

      expect(artifact.content).toEqual(row.pdfContent);
    });
  });

  // ── Handlebars template variable substitution ──────────────────────────────

  describe('template variable substitution', () => {
    it('substitutes quotation number into the generated HTML', async () => {
      mockQuotationsService.getQuotationWorkspace.mockResolvedValue(
        makeQuotationWorkspace({ quotationNo: 'QT-SPECIAL-999' }),
      );
      const doc = await service.generateDocument('quotation', 'qt-1', makeDocReq({ language: 'en' }), makeActor());
      expect(doc.htmlContent).toContain('QT-SPECIAL-999');
    });

    it('substitutes company name into the generated HTML', async () => {
      const doc = await service.generateDocument('quotation', 'qt-1', makeDocReq({ language: 'en' }), makeActor());
      expect(doc.htmlContent).toContain('Test Company Ltd');
    });

    it('substitutes customer name into the generated HTML', async () => {
      mockQuotationsService.getQuotationWorkspace.mockResolvedValue(
        makeQuotationWorkspace({ requesterCompanyName: 'BigClient Inc.' }),
      );
      const doc = await service.generateDocument('quotation', 'qt-1', makeDocReq({ language: 'en' }), makeActor());
      expect(doc.htmlContent).toContain('BigClient Inc.');
    });
  });

  // ── updateTemplate / resolveTemplate override ──────────────────────────────

  describe('updateTemplate (custom override)', () => {
    it('generates document using the custom template when one is set', async () => {
      const first = DEFAULT_TEMPLATES[0];
      if (!first) return;

      await service.updateTemplate(
        first.documentType,
        first.language,
        { htmlContent: '<html><body>CUSTOM_MARKER {{quotationNo}}</body></html>' },
        makeActor(),
      );

      // Make languagePolicy return the correct language for the custom template
      mockLanguagePolicy.resolveDocumentLanguage.mockResolvedValue({
        language: first.language,
        source: 'user_selected',
      });

      if (first.documentType === 'quotation') {
        const doc = await service.generateDocument(
          'quotation',
          'qt-tmpl',
          makeDocReq({ documentType: first.documentType, language: first.language }),
          makeActor(),
        );
        expect(doc.htmlContent).toContain('CUSTOM_MARKER');
      }
    });

    it('getTemplate returns isDefault=false after a custom override is saved', async () => {
      const first = DEFAULT_TEMPLATES[0];
      if (!first) return;

      await service.updateTemplate(
        first.documentType,
        first.language,
        { htmlContent: '<html><body>override</body></html>' },
        makeActor(),
      );

      const template = await service.getTemplate(first.documentType, first.language);
      expect(template.isDefault).toBe(false);
    });
  });
});
