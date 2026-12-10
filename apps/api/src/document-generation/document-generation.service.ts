import { assertQuotationReadyForIssue } from '../quotations/quotation-quantity';
import { assertShipmentDocumentBuyer, shipmentBuyerFields } from '../sales-orders/shipment-buyer';
import { participantDocumentDetails } from './participant-document-details';
import { assertSalesOrderCustomerResolved, assertOperationalSalesOrder } from '../sales-orders/sales-order-history';
import {
  ConflictException,
  Injectable,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import Handlebars from 'handlebars';
import { PrismaService } from '../database/prisma.service';
import { LogisticsService } from '../logistics/logistics.service';
import { quotationVatAmount } from '../quotations/quotation-vat';
import { QuotationsService } from '../quotations/quotations.service';
import { SalesOrdersService } from '../sales-orders/sales-orders.service';
import { AuditService } from '../users/audit.service';
import { SettingsService } from '../settings/settings.service';
import { parseFinancialAmount } from '../common/money-input';
import { TenantContextService } from '../common/tenant-context.service';
import { VatService } from '../vat/vat.service';
import type { AuthUser } from '../auth/auth.types';
import { DEFAULT_TEMPLATES, buildBaseStyles } from './default-templates';
import { DocumentPdfRenderer } from './document-pdf.renderer';
import { LanguagePolicyService } from './language-policy.service';
import type {
  DocumentLanguage,
  DocumentLanguageSource,
  DocumentTemplate,
  DocumentType,
  DocumentRenderSnapshot,
  GenerateDocumentRequest,
  GeneratedDocument,
  GeneratedDocumentSummary,
  LegalSnapshot,
  UpdateTemplateRequest,
} from './document-generation.types';

const DOC_TYPE_LABELS: Record<string, Record<string, string>> = {
  ru: { quotation: 'КП', specification: 'Спецификация', invoice: 'Счёт', sales_order: 'СО', shipment: 'Отгрузка', cmr: 'CMR', packing_list: 'Уп. лист', consignment_note: 'Накладная', bill_of_lading: 'B/L', air_waybill: 'AWB', certificate_of_origin: 'Серт. происх.', technical_description: 'Тех. описание' },
  en: { quotation: 'QT', specification: 'SPEC', invoice: 'INV', sales_order: 'SO', shipment: 'SHIP', cmr: 'CMR', packing_list: 'Packing List', consignment_note: 'Consignment Note', bill_of_lading: 'B/L', air_waybill: 'AWB', certificate_of_origin: 'CoO', technical_description: 'Tech Desc' },
  he: { quotation: 'הצ״מ', specification: 'מפרט', invoice: 'חשבונית', sales_order: 'הזמנה', shipment: 'משלוח', cmr: 'CMR', packing_list: 'רשימת אריזה', consignment_note: 'שטר מטען', bill_of_lading: 'שט״מ ימי', air_waybill: 'AWB', certificate_of_origin: 'תע״מ', technical_description: 'תיאור טכני' },
};

type DocumentDetailKey =
  | 'vat'
  | 'vatUndetermined'
  | 'vatBasisDomestic'
  | 'vatBasisExport'
  | 'vatBasisCounterparty'
  | 'vatBasisOverride'
  | 'mode'
  | 'carrier'
  | 'from'
  | 'to'
  | 'eta'
  | 'tracking'
  | 'billOfLading'
  | 'awb'
  | 'vessel'
  | 'voyage'
  | 'portOfLoading'
  | 'portOfDischarge'
  | 'container'
  | 'airline'
  | 'departureAirport'
  | 'arrivalAirport'
  | 'packaging';

const DOCUMENT_DETAIL_LABELS: Record<
  DocumentLanguage,
  Record<DocumentDetailKey, string>
> = {
  en: {
    vat: 'VAT',
    vatUndetermined: 'Not determined',
    vatBasisDomestic: 'seller and buyer in the same country',
    vatBasisExport: 'export, zero-rated',
    vatBasisCounterparty: 'the customer’s own rule',
    vatBasisOverride: 'rule chosen for this quotation',
    mode: 'Transport mode',
    carrier: 'Carrier',
    from: 'From',
    to: 'To',
    eta: 'ETA',
    tracking: 'Tracking',
    billOfLading: 'Bill of lading',
    awb: 'Air waybill',
    vessel: 'Vessel',
    voyage: 'Voyage',
    portOfLoading: 'Port of loading',
    portOfDischarge: 'Port of discharge',
    container: 'Container',
    airline: 'Airline',
    departureAirport: 'Departure airport',
    arrivalAirport: 'Arrival airport',
    packaging: 'Packaging',
  },
  ru: {
    vat: 'НДС',
    vatUndetermined: 'Не определено',
    vatBasisDomestic: 'продавец и покупатель в одной стране',
    vatBasisExport: 'экспорт, ставка 0%',
    vatBasisCounterparty: 'правило контрагента',
    vatBasisOverride: 'правило выбрано для этого КП',
    mode: 'Вид перевозки',
    carrier: 'Перевозчик',
    from: 'Откуда',
    to: 'Куда',
    eta: 'Ожидаемое прибытие',
    tracking: 'Трекинг',
    billOfLading: 'Коносамент',
    awb: 'Авианакладная',
    vessel: 'Судно',
    voyage: 'Рейс',
    portOfLoading: 'Порт погрузки',
    portOfDischarge: 'Порт выгрузки',
    container: 'Контейнер',
    airline: 'Авиакомпания',
    departureAirport: 'Аэропорт отправления',
    arrivalAirport: 'Аэропорт прибытия',
    packaging: 'Упаковка',
  },
  he: {
    vat: 'מע״מ',
    vatUndetermined: 'לא נקבע',
    vatBasisDomestic: 'המוכר והקונה באותה מדינה',
    vatBasisExport: 'יצוא, שיעור אפס',
    vatBasisCounterparty: 'כלל של הלקוח',
    vatBasisOverride: 'כלל שנבחר להצעה זו',
    mode: 'אופן הובלה',
    carrier: 'מוביל',
    from: 'מוצא',
    to: 'יעד',
    eta: 'הגעה משוערת',
    tracking: 'מעקב',
    billOfLading: 'שטר מטען',
    awb: 'שטר מטען אווירי',
    vessel: 'אונייה',
    voyage: 'מסע',
    portOfLoading: 'נמל טעינה',
    portOfDischarge: 'נמל פריקה',
    container: 'מכולה',
    airline: 'חברת תעופה',
    departureAirport: 'שדה תעופה מוצא',
    arrivalAirport: 'שדה תעופה יעד',
    packaging: 'אריזה',
  },
};

const GENERATED_DOCUMENT_SELECT = {
  id: true,
  entityType: true,
  entityId: true,
  documentType: true,
  language: true,
  version: true,
  title: true,
  htmlContent: true,
  sendStatus: true,
  sentAt: true,
  createdByLogin: true,
  documentLanguageSource: true,
  legalSnapshotJson: true,
  sourceRevisionId: true,
  sourceRevisionNo: true,
  artifactSha256: true,
  artifactSize: true,
  createdAt: true,
} satisfies Prisma.DocGeneratedDocumentSelect;

type GeneratedDocumentRow = Prisma.DocGeneratedDocumentGetPayload<{
  select: typeof GENERATED_DOCUMENT_SELECT;
}>;

interface OurCompanyProfile {
  name: string;
  address: string;
  phone: string;
  email: string;
  taxId: string;
  bankDetails: string;
  accentColor: string;
  font: string;
  stampUrl: string | null;
  signatoryName: string;
  signatoryTitle: string;
  logoUrl: string | null;
}

/**
 * Entity-specific context built by each strategy method.
 * `generateDocument` uses this to drive the shared persist / audit flow.
 */
interface EntityDocContext {
  language: DocumentLanguage;
  languageSource: DocumentLanguageSource;
  /** Template variables — merged with brandingStyles before render. */
  templateData: Record<string, unknown>;
  /** Called after version is known; builds the final document title. */
  buildTitle: (version: number) => string;
  entityLabel: string;
  counterpartyName: string | null;
  sourceRevisionId: string | null;
  sourceRevisionNo: number | null;
  sourceRevisionSnapshotHash?: string | null;
  buildRenderSnapshot: (
    generatedAt: string,
    version: number,
  ) => DocumentRenderSnapshot;
  /** Optional post-persist hook (e.g. update legal status on the parent entity). */
  afterGenerate?: (actor: AuthUser) => Promise<void>;
}

interface BuiltDocumentArtifact {
  doc: GeneratedDocument;
  pdfContent: Buffer;
  renderSnapshot: DocumentRenderSnapshot;
}

interface DocumentTenantCache {
  generatedDocuments: GeneratedDocument[];
  customTemplates: DocumentTemplate[];
}

@Injectable()
export class DocumentGenerationService implements OnModuleInit {
  private readonly localCache: DocumentTenantCache = {
    generatedDocuments: [],
    customTemplates: [],
  };
  private readonly tenantCaches = new Map<
    string,
    Promise<DocumentTenantCache>
  >();
  private readonly inMemoryPdfArtifacts = new Map<string, Buffer>();

  constructor(
    private readonly prismaService: PrismaService,
    private readonly quotationsService: QuotationsService,
    private readonly salesOrdersService: SalesOrdersService,
    private readonly logisticsService: LogisticsService,
    private readonly auditService: AuditService,
    private readonly settingsService: SettingsService,
    private readonly tenantContext: TenantContextService,
    private readonly languagePolicyService: LanguagePolicyService,
    private readonly vatService: VatService,
    private readonly pdfRenderer: DocumentPdfRenderer,
  ) {}

  async onModuleInit(): Promise<void> {
    const isConnected = await this.prismaService.connectIfConfigured();
    if (!isConnected) return;
    await this.seedDefaultTemplatesIfNeeded();
    await this.ensureCache();
  }

  private async ensureCache(): Promise<DocumentTenantCache> {
    if (!this.prismaService.connectionEnabled) return this.localCache;
    const tenantId = this.tenantContext.getTenantId();
    let cachePromise = this.tenantCaches.get(tenantId);
    if (!cachePromise) {
      cachePromise = Promise.all([
        this.loadGeneratedFromPrisma(tenantId),
        this.loadTemplatesFromPrisma(tenantId),
      ]).then(([generatedDocuments, customTemplates]) => ({
        generatedDocuments,
        customTemplates,
      }));
      this.tenantCaches.set(tenantId, cachePromise);
    }
    return cachePromise;
  }

  // ---------------------------------------------------------------------------
  // Public API
  // ---------------------------------------------------------------------------

  /** Reload summaries after another service atomically marks an artifact sent. */
  async reloadFromDb(): Promise<void> {
    if (!this.prismaService.connectionEnabled) return;
    const tenantId = this.tenantContext.getTenantId();
    this.tenantCaches.delete(tenantId);
    await this.ensureCache();
  }

  private async checkShipmentBuyer(entityType:string,entityId:string):Promise<void> {
    if (entityType !== 'shipment' || !this.prismaService.connectionEnabled) return;
    const tenantId=this.tenantContext.getTenantId();
    const shipment=await this.prismaService.logShipment.findFirst({where:{tenantId,id:entityId},select:shipmentBuyerFields});
    if (!shipment) throw new NotFoundException('Shipment not found');
    await assertShipmentDocumentBuyer(this.prismaService,tenantId,shipment);
  }

  async generateDocument(
    entityType: string,
    entityId: string,
    req: GenerateDocumentRequest,
    actor: AuthUser,
  ): Promise<GeneratedDocument> {
    await this.checkShipmentBuyer(entityType,entityId);
    const cache = await this.ensureCache();

    // Capture before reading the cached render context. A selected text erasure
    // increments this native quotation version; a late render must be rebuilt.
    const quotationVersion = entityType === 'quotation' && this.prismaService.connectionEnabled
      ? (await this.prismaService.salesQuotation.findFirstOrThrow({ where: { id: entityId, tenantId: this.tenantContext.getTenantId() }, select: { participantsVersion: true } })).participantsVersion
      : undefined;
    if (quotationVersion !== undefined) await this.quotationsService.reloadFromDb();
    const ourCompany = await this.resolveOurCompany();
    const ctx = await this.buildEntityContext(entityType, entityId, req, ourCompany);
    const brandingStyles = buildBaseStyles(ourCompany.accentColor || '#0f172a', ourCompany.font || 'inter');
    const templateContent = this.resolveTemplate(
      req.documentType,
      ctx.language,
      cache.customTemplates,
    );
    const htmlContent = Handlebars.compile(templateContent)({ ...ctx.templateData, brandingStyles });

    const buildArtifact = async (version: number): Promise<BuiltDocumentArtifact> => {
      const generatedAt = new Date().toISOString();
      const title = ctx.buildTitle(version);
      const renderSnapshot = ctx.buildRenderSnapshot(generatedAt, version);
      const pdfContent = await this.pdfRenderer.render(title, renderSnapshot);
      const artifactSha256 = createHash('sha256').update(pdfContent).digest('hex');
      const legalSnapshot: LegalSnapshot = {
        generatedAt,
        documentLanguage: ctx.language,
        languageSource: ctx.languageSource,
        ourCompany: {
          name: ourCompany.name,
          taxId: ourCompany.taxId,
          address: ourCompany.address,
          email: ourCompany.email,
        },
        counterparty: ctx.counterpartyName ? { legalName: ctx.counterpartyName } : undefined,
        documentType: req.documentType,
        entityId,
        generatedByUserId: actor.id,
        generatedByLogin: actor.login,
        ...(ctx.sourceRevisionSnapshotHash
          ? { sourceRevisionSnapshotHash: ctx.sourceRevisionSnapshotHash }
          : {}),
      };
      const doc: GeneratedDocument = {
        id: randomUUID(),
        entityType,
        entityId,
        documentType: req.documentType,
        language: ctx.language,
        version,
        title,
        htmlContent,
        sendStatus: 'created',
        sentAt: null,
        createdByLogin: actor.login,
        documentLanguageSource: ctx.languageSource,
        createdAt: generatedAt,
        legalSnapshotJson: legalSnapshot,
        sourceRevisionId: ctx.sourceRevisionId,
        sourceRevisionNo: ctx.sourceRevisionNo,
        artifactSha256,
        artifactSize: pdfContent.length,
      };
      return { doc, pdfContent, renderSnapshot };
    };

    let artifact: Awaited<ReturnType<typeof buildArtifact>>;
    if (this.prismaService.connectionEnabled) {
      artifact = await this.createPersistentArtifactWithRetry(
        entityType,
        entityId,
        req.documentType,
        ctx.language,
        buildArtifact,
        quotationVersion,
      );
    } else {
      artifact = await buildArtifact(
        this.nextCachedVersionFor(
          cache.generatedDocuments,
          entityType,
          entityId,
          req.documentType,
          ctx.language,
        ),
      );
      this.inMemoryPdfArtifacts.set(artifact.doc.id, artifact.pdfContent);
    }
    const { doc } = artifact;

    // The in-memory list is only a read-through cache. Never expose a document
    // there before its authoritative database write has succeeded.
    cache.generatedDocuments.unshift(doc);

    await ctx.afterGenerate?.(actor);

    await this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'document.generated',
      entityType,
      entityId,
      entityLabel: ctx.entityLabel,
      detail: {
        documentType: req.documentType,
        language: ctx.language,
        version: doc.version,
        title: doc.title,
        sourceRevisionId: doc.sourceRevisionId,
        artifactSha256: doc.artifactSha256,
      },
    });

    return doc;
  }

  async listGeneratedDocuments(entityType: string, entityId: string): Promise<GeneratedDocumentSummary[]> {
    const cache = await this.ensureCache();
    const documents = this.prismaService.connectionEnabled
      ? (
          await this.prismaService.docGeneratedDocument.findMany({
            where: {
              tenantId: this.tenantContext.getTenantId(),
              entityType,
              entityId,
            },
            orderBy: { createdAt: 'desc' },
            take: 200,
            select: GENERATED_DOCUMENT_SELECT,
          })
        ).map((row) => this.mapGeneratedDocument(row))
      : cache.generatedDocuments.filter(
          (doc) => doc.entityType === entityType && doc.entityId === entityId,
        );
    return documents.map((document) => {
      const { htmlContent, ...summary } = document;
      void htmlContent;
      return summary;
    });
  }

  async getGeneratedDocument(documentId: string): Promise<GeneratedDocument> {
    const cache = await this.ensureCache();
    const cached = cache.generatedDocuments.find((doc) => doc.id === documentId);
    if (cached) return cached;

    if (this.prismaService.connectionEnabled) {
      const row = await this.prismaService.docGeneratedDocument.findFirst({
        where: {
          id: documentId,
          tenantId: this.tenantContext.getTenantId(),
        },
        select: GENERATED_DOCUMENT_SELECT,
      });
      if (row) {
        const doc = this.mapGeneratedDocument(row);
        cache.generatedDocuments.unshift(doc);
        return doc;
      }
    }

    throw new NotFoundException('Generated document not found');
  }

  async getGeneratedPdf(
    documentId: string,
  ): Promise<{ content: Buffer; fileName: string }> {
    await this.getGeneratedDocument(documentId);

    if (this.prismaService.connectionEnabled) {
      const row = await this.prismaService.docGeneratedDocument.findFirst({
        where: {
          id: documentId,
          tenantId: this.tenantContext.getTenantId(),
        },
        select: { pdfContent: true },
      });
      if (!row?.pdfContent) {
        throw new NotFoundException('Generated PDF artifact not found');
      }
      return {
        content: Buffer.from(row.pdfContent),
        fileName: `document-${documentId}.pdf`,
      };
    }

    const content = this.inMemoryPdfArtifacts.get(documentId);
    if (!content) throw new NotFoundException('Generated PDF artifact not found');
    return { content: Buffer.from(content), fileName: `document-${documentId}.pdf` };
  }

  async markAsSent(documentId: string, actor: AuthUser): Promise<GeneratedDocumentSummary> {
    const cache = await this.ensureCache();
    const doc = cache.generatedDocuments.find((d) => d.id === documentId);
    if (!doc) throw new NotFoundException('Generated document not found');
    await this.checkShipmentBuyer(doc.entityType,doc.entityId);
    if (doc.entityType === 'sales_order') {
      const source = await this.salesOrdersService.getSalesOrderWorkspace(doc.entityId);
      assertOperationalSalesOrder(source.order);
      assertSalesOrderCustomerResolved(source.order);
    }
    if (doc.entityType === 'quotation') {
      throw new ConflictException({
        code: 'QUOTATION_DELIVERY_REQUIRED',
        message:
          'Quotation documents can only become sent through durable quotation email delivery',
      });
    }

    const sentAt = new Date().toISOString();

    if (this.prismaService.connectionEnabled) {
      const tenantId = this.tenantContext.getTenantId();
      const result = await this.prismaService.docGeneratedDocument.updateMany({
        where: { id: documentId, tenantId },
        data: { sendStatus: 'sent', sentAt: new Date(sentAt) },
      });
      if (result.count !== 1) {
        throw new NotFoundException('Generated document not found');
      }
    }

    // Update the cache only after the durable state transition succeeds.
    doc.sendStatus = 'sent';
    doc.sentAt = sentAt;

    await this.updateLegalStatusAfterSend(doc.entityType, doc.entityId, actor);

    await this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'document.marked_sent',
      entityType: doc.entityType,
      entityId: doc.entityId,
      entityLabel: doc.title,
      detail: { documentId, sentAt: doc.sentAt },
    });

    const { htmlContent, ...summary } = doc;
    void htmlContent;
    return summary;
  }

  async listTemplates(): Promise<Omit<DocumentTemplate, 'htmlContent'>[]> {
    const cache = await this.ensureCache();
    return DEFAULT_TEMPLATES.map((t) => {
      const override = cache.customTemplates.find(
        (c) => c.documentType === t.documentType && c.language === t.language,
      );
      return {
        id: override?.id ?? `default-${t.documentType}-${t.language}`,
        documentType: t.documentType,
        language: t.language,
        name: override?.name ?? t.name,
        isDefault: !override,
        updatedAt: override?.updatedAt ?? '',
      };
    });
  }

  async getTemplate(documentType: DocumentType, language: DocumentLanguage): Promise<DocumentTemplate> {
    const cache = await this.ensureCache();
    const override = cache.customTemplates.find(
      (c) => c.documentType === documentType && c.language === language,
    );
    const defaultEntry = DEFAULT_TEMPLATES.find(
      (t) => t.documentType === documentType && t.language === language,
    );

    if (!defaultEntry) {
      throw new NotFoundException(`No template found for ${documentType}/${language}`);
    }

    return {
      id: override?.id ?? `default-${documentType}-${language}`,
      documentType,
      language,
      name: override?.name ?? defaultEntry.name,
      htmlContent: override?.htmlContent ?? defaultEntry.htmlContent,
      isDefault: !override,
      updatedAt: override?.updatedAt ?? '',
    };
  }

  async updateTemplate(
    documentType: DocumentType,
    language: DocumentLanguage,
    req: UpdateTemplateRequest,
    actor: AuthUser,
  ): Promise<DocumentTemplate> {
    const cache = await this.ensureCache();
    const defaultEntry = DEFAULT_TEMPLATES.find(
      (t) => t.documentType === documentType && t.language === language,
    );
    if (!defaultEntry) {
      throw new NotFoundException(`No default template found for ${documentType}/${language}`);
    }

    const existing = cache.customTemplates.find(
      (c) => c.documentType === documentType && c.language === language,
    );

    const now = new Date().toISOString();

    if (existing) {
      existing.name = req.name ?? existing.name;
      existing.htmlContent = req.htmlContent;
      existing.isDefault = false;
      existing.updatedAt = now;

      if (this.prismaService.connectionEnabled) {
        await this.prismaService.docDocumentTemplate.update({
          where: { tenantId_documentType_language: { tenantId: this.tenantContext.getTenantId(), documentType, language } },
          data: { name: existing.name, htmlContent: existing.htmlContent },
        });
      }
    } else {
      const newTemplate: DocumentTemplate = {
        id: `tmpl-${documentType}-${language}`,
        documentType,
        language,
        name: req.name ?? defaultEntry.name,
        htmlContent: req.htmlContent,
        isDefault: false,
        updatedAt: now,
      };
      cache.customTemplates.push(newTemplate);

      if (this.prismaService.connectionEnabled) {
        await this.prismaService.docDocumentTemplate.upsert({
          where: { tenantId_documentType_language: { tenantId: this.tenantContext.getTenantId(), documentType, language } },
          update: { name: newTemplate.name, htmlContent: newTemplate.htmlContent },
          create: {
            tenantId: this.tenantContext.getTenantId(),
            documentType,
            language,
            name: newTemplate.name,
            htmlContent: newTemplate.htmlContent,
            isDefault: false,
          },
        });
      }
    }

    await this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'document.template_updated',
      entityType: 'document_template',
      entityId: null,
      entityLabel: `${documentType}/${language}`,
      detail: { documentType, language },
    });

    return this.getTemplate(documentType, language);
  }

  async resetTemplateToDefault(
    documentType: DocumentType,
    language: DocumentLanguage,
    actor: AuthUser,
  ): Promise<DocumentTemplate> {
    const cache = await this.ensureCache();
    const idx = cache.customTemplates.findIndex(
      (c) => c.documentType === documentType && c.language === language,
    );
    if (idx !== -1) {
      cache.customTemplates.splice(idx, 1);
    }

    if (this.prismaService.connectionEnabled) {
      await this.prismaService.docDocumentTemplate.deleteMany({
        where: { tenantId: this.tenantContext.getTenantId(), documentType, language },
      });
    }

    await this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'document.template_reset',
      entityType: 'document_template',
      entityId: null,
      entityLabel: `${documentType}/${language}`,
      detail: { documentType, language },
    });

    return this.getTemplate(documentType, language);
  }

  // ---------------------------------------------------------------------------
  // Entity-type strategy dispatch
  // ---------------------------------------------------------------------------

  private async buildEntityContext(
    entityType: string,
    entityId: string,
    req: GenerateDocumentRequest,
    ourCompany: OurCompanyProfile,
  ): Promise<EntityDocContext> {
    const strategies: Record<string, () => Promise<EntityDocContext>> = {
      quotation: () => this.buildQuotationContext(entityId, req, ourCompany),
      sales_order: () => this.buildSalesOrderContext(entityId, req, ourCompany),
      shipment: () => this.buildShipmentContext(entityId, req, ourCompany),
    };

    const strategy = strategies[entityType];
    if (!strategy) {
      throw new NotFoundException(`Document generation not supported for entity type: ${entityType}`);
    }
    return strategy();
  }

  private quotationMoneyDisplay(
    value: unknown,
    currencyCode: string,
  ): string | undefined {
    if (value === null || value === undefined) return undefined;
    if (typeof value === 'number') {
      return Number.isFinite(value)
        ? `${currencyCode} ${value.toFixed(2)}`
        : undefined;
    }
    if (typeof value !== 'string') return undefined;
    const text = value.trim();
    if (!text) return undefined;
    if (/^[A-Z]{3}\s+[-+]?\d/u.test(text)) return text;
    return `${currencyCode} ${text}`;
  }

  private quotationLayoutRows(
    revision: Awaited<
      ReturnType<QuotationsService['getQuotationWorkspace']>
    >['currentRevision'],
  ) {
    const rows =
      revision.layoutRows ??
      revision.lines.map((line) => ({
        type: 'product' as const,
        lineId: line.id,
      }));
    const productIds = rows
      .filter((row) => row.type === 'product')
      .map((row) => row.lineId);
    const lineIds = revision.lines.map((line) => line.id);
    const structuralIds = rows
      .filter((row) => row.type !== 'product')
      .map((row) => row.id);
    if (
      productIds.length !== lineIds.length ||
      productIds.some((lineId, index) => lineId !== lineIds[index]) ||
      new Set(productIds).size !== productIds.length ||
      new Set(structuralIds).size !== structuralIds.length
    ) {
      throw new ConflictException(
        'Quotation layout does not match the exact commercial line order',
      );
    }
    return rows;
  }

  private async buildQuotationContext(
    entityId: string,
    req: GenerateDocumentRequest,
    ourCompany: OurCompanyProfile,
  ): Promise<EntityDocContext> {
    const workspace = await this.quotationsService.getQuotationWorkspace(entityId);
    const {
      currentRevision: revision,
      currentRevisionSnapshotHash,
      quotation,
    } = workspace;
    assertQuotationReadyForIssue(revision.lines);

    const counterpartyCompanyId = revision.participants?.quoteRecipient.companyId ?? quotation.requesterCompanyId ?? null;
    const resolved = await this.languagePolicyService.resolveDocumentLanguage({
      counterpartyCompanyId,
      contactId: null,
      userOverride: req.language ?? null,
    });
    const { language, source: languageSource } = resolved;

    const lines = revision.lines.map((line, idx) => ({
      lineNo: idx + 1,
      description: line.productName || line.requestedText,
      quantity: line.quantity,
      uom: line.uom,
      unitPrice: line.unitPrice,
      lineTotal: line.lineTotal,
      currencyCode: revision.currencyCode,
    }));
    const lineById = new Map(revision.lines.map((line) => [line.id, line]));
    let productLineNo = 0;
    const layoutRows = this.quotationLayoutRows(revision).map((row) => {
      if (row.type !== 'product') {
        return {
          ...row,
          isProduct: false,
          isSection: row.type === 'section',
          isNote: row.type === 'note',
        };
      }
      const line = lineById.get(row.lineId);
      if (!line) {
        throw new ConflictException(
          `Quotation layout references missing line ${row.lineId}`,
        );
      }
      productLineNo += 1;
      return {
        type: 'product' as const,
        lineId: line.id,
        lineNo: productLineNo,
        isProduct: true,
        isSection: false,
        isNote: false,
        description: line.productName || line.requestedText,
        quantity: line.quantity,
        uom: line.uom,
        unitPrice: this.quotationMoneyDisplay(
          line.unitPrice,
          revision.currencyCode,
        ),
        lineTotal: this.quotationMoneyDisplay(
          line.lineTotal,
          revision.currencyCode,
        ),
        currencyCode: revision.currencyCode,
      };
    });
    const notOffered = req.documentType === 'quotation'
      ? revision.notOfferedLines ?? []
      : [];
    if (notOffered.length > 0) {
      const sectionLabel = {
        en: 'Items not offered',
        ru: 'Позиции, которые не предлагаем',
        he: 'פריטים שאינם מוצעים',
      }[language];
      const reasonLabel = {
        en: 'Reason',
        ru: 'Причина',
        he: 'סיבה',
      }[language];
      layoutRows.push({
        id: `not-offered-${revision.revisionId}`,
        type: 'section',
        text: sectionLabel,
        isProduct: false,
        isSection: true,
        isNote: false,
      });
      for (const line of notOffered) {
        layoutRows.push({
          id: `not-offered-${line.rfqLineId}`,
          type: 'note',
          text: `${line.requestedText} — ${reasonLabel}: ${line.reason}`,
          isProduct: false,
          isSection: false,
          isNote: true,
        });
      }
    }
    const renderLayoutRows = layoutRows.map((row) =>
      row.type === 'product'
        ? {
            type: 'product' as const,
            lineNo: row.lineNo,
            description: row.description,
            quantity: String(row.quantity),
            uom: row.uom,
            unitPrice: row.unitPrice,
            lineTotal: row.lineTotal,
          }
        : {
            id: row.id,
            type: row.type,
            text: row.text,
          },
    );
    const subtotalDisplay = this.quotationMoneyDisplay(
      revision.subtotal,
      revision.currencyCode,
    );
    const totalAmountDisplay = this.quotationMoneyDisplay(
      revision.totalAmount,
      revision.currencyCode,
    );

    // FEAT-141 — the quotation's own tax position, taken from the revision
    // rather than recomputed, so the PDF and the screen cannot disagree. The
    // template said "excl. VAT" and then printed the same number as the total,
    // promising a step that never ran.
    const quotationVat = revision.vat ?? null;
    const quotationVatAmountNumeric = quotationVat
      ? quotationVatAmount(parseFinancialAmount(revision.subtotal), quotationVat.ratePct)
      : 0;
    const quotationGrandTotalNumeric =
      parseFinancialAmount(revision.subtotal) + quotationVatAmountNumeric;
    const quotationVatData =
      quotationVat && quotationVat.basis !== 'undetermined'
        ? {
            hasQuotationVat: true as const,
            quotationVatLabel:
              quotationVat.label ||
              `${DOCUMENT_DETAIL_LABELS[language].vat} ${quotationVat.ratePct}%`,
            // These amounts are computed numbers, so formatting is guaranteed
            // to produce a string rather than the optional legacy-money shape.
            quotationVatDisplay: `${revision.currencyCode} ${quotationVatAmountNumeric.toFixed(2)}`,
            grandTotalDisplay: `${revision.currencyCode} ${quotationGrandTotalNumeric.toFixed(2)}`,
          }
        : {
            hasQuotationVat: false as const,
            ...(req.documentType === 'quotation'
              ? {
                  quotationVatLabel: DOCUMENT_DETAIL_LABELS[language].vat,
                  quotationVatDisplay: DOCUMENT_DETAIL_LABELS[language].vatUndetermined,
                  grandTotalDisplay: undefined,
                }
              : { grandTotalDisplay: totalAmountDisplay }),
          };

    const baseTemplateData: Record<string, unknown> = {
      quotationNo: quotation.quotationNo,
      revisionNo: revision.revisionNo,
      date: new Date().toISOString().slice(0, 10),
      validUntil: revision.validUntil,
      incoterm: revision.incoterm,
      paymentTerms: revision.paymentTerms,
      currencyCode: revision.currencyCode,
      subtotal: revision.subtotal,
      totalAmount: revision.totalAmount,
      rfqNo: quotation.linkedRfqNo,
      notes: quotation.notes || '',
      ourCompany,
      customer: { name: revision.participants?.quoteRecipient.name ?? quotation.requesterCompanyName },
      transactionParticipants: participantDocumentDetails(revision.participants, language),
      lines,
      layoutRows,
      subtotalDisplay,
      totalAmountDisplay,
      ...quotationVatData,
    };

    const vatData = req.documentType === 'invoice'
      ? await this.resolveVatData(counterpartyCompanyId, parseFinancialAmount(revision.subtotal))
      : {};
    const invoiceVatAmount =
      typeof vatData['vatAmount'] === 'string' ? vatData['vatAmount'] : null;
    const invoiceVatLabel =
      typeof vatData['vatLabel'] === 'string'
        ? vatData['vatLabel']
        : DOCUMENT_DETAIL_LABELS[language].vat;
    const invoiceSubtotal =
      typeof vatData['subtotal'] === 'string'
        ? vatData['subtotal']
        : revision.subtotal;
    const invoiceGrandTotal =
      typeof vatData['grandTotal'] === 'string'
        ? vatData['grandTotal']
        : revision.totalAmount;

    return {
      language,
      languageSource,
      templateData: { ...baseTemplateData, ...vatData },
      buildTitle: (version) => {
        const typeLabel = DOC_TYPE_LABELS[language]?.[req.documentType] ?? req.documentType.toUpperCase();
        return `${typeLabel} ${quotation.quotationNo}/R${revision.revisionNo} (${language.toUpperCase()}) v${version}`;
      },
      entityLabel: quotation.quotationNo,
      counterpartyName: revision.participants?.quoteRecipient.name ?? quotation.requesterCompanyName ?? null,
      sourceRevisionId: revision.revisionId,
      sourceRevisionNo: revision.revisionNo,
      sourceRevisionSnapshotHash: currentRevisionSnapshotHash,
      buildRenderSnapshot: (generatedAt, version) => ({
        language,
        documentType: req.documentType,
        referenceNo: quotation.quotationNo,
        revisionNo: revision.revisionNo,
        sourceRevisionSnapshotHash: currentRevisionSnapshotHash,
        version,
        generatedAt,
        ourCompany: {
          name: ourCompany.name,
          address: ourCompany.address,
          phone: ourCompany.phone,
          email: ourCompany.email,
          taxId: ourCompany.taxId,
        },
        counterpartyName: revision.participants?.quoteRecipient.name ?? quotation.requesterCompanyName ?? null,
        currencyCode: revision.currencyCode,
        validUntil: revision.validUntil ?? undefined,
        incoterm: revision.incoterm ?? undefined,
        paymentTerms: revision.paymentTerms ?? undefined,
        details:
          req.documentType === 'quotation'
            ? [
                ...participantDocumentDetails(revision.participants, language),
                quotationVat && quotationVat.basis !== 'undetermined'
                  ? {
                      // A free-form rule name may omit or contradict its rate.
                      // State the authoritative pinned rate and basis instead.
                      label: `${DOCUMENT_DETAIL_LABELS[language].vat} ${quotationVat.ratePct}% · ${ {
                        domestic: DOCUMENT_DETAIL_LABELS[language].vatBasisDomestic,
                        export: DOCUMENT_DETAIL_LABELS[language].vatBasisExport,
                        counterparty_rule: DOCUMENT_DETAIL_LABELS[language].vatBasisCounterparty,
                        rule_override: DOCUMENT_DETAIL_LABELS[language].vatBasisOverride,
                      }[quotationVat.basis] }`,
                      value: `${revision.currencyCode} ${quotationVatAmountNumeric.toFixed(2)}`,
                    }
                  : {
                      label: DOCUMENT_DETAIL_LABELS[language].vat,
                      value: DOCUMENT_DETAIL_LABELS[language].vatUndetermined,
                    },
              ]
            : req.documentType === 'invoice' && invoiceVatAmount !== null
            ? [
                {
                  label: invoiceVatLabel,
                  value: `${revision.currencyCode} ${invoiceVatAmount}`,
                },
              ]
            : undefined,
        subtotal: this.quotationMoneyDisplay(
          invoiceSubtotal,
          revision.currencyCode,
        ),
        // The PDF must use the same pinned quotation position as the HTML.
        // Unknown VAT permits a subtotal, but no confirmed payable amount.
        totalAmount:
          req.documentType === 'quotation'
            ? quotationVatData.hasQuotationVat
              ? quotationVatData.grandTotalDisplay
              : undefined
            : this.quotationMoneyDisplay(
                invoiceGrandTotal,
                revision.currencyCode,
              ),
        notes: quotation.notes || undefined,
        lines: revision.lines.map((line) => ({
          description: line.productName || line.requestedText,
          quantity: String(line.quantity),
          uom: line.uom,
          unitPrice: this.quotationMoneyDisplay(
            line.unitPrice,
            revision.currencyCode,
          ),
          lineTotal: this.quotationMoneyDisplay(
            line.lineTotal,
            revision.currencyCode,
          ),
        })),
        layoutRows: renderLayoutRows,
      }),
      afterGenerate: async (actor) => {
        try {
          await this.quotationsService.updateDocumentLegalStatus(entityId, { documentStatusLegal: 'issued' }, actor);
        } catch (e) {
          console.warn('[document-generation] Failed to update documentStatusLegal for quotation', entityId, e);
        }
      },
    };
  }

  private async buildSalesOrderContext(
    entityId: string,
    req: GenerateDocumentRequest,
    ourCompany: OurCompanyProfile,
  ): Promise<EntityDocContext> {
    const workspace = await this.salesOrdersService.getSalesOrderWorkspace(entityId);
    assertOperationalSalesOrder(workspace.order);
    assertSalesOrderCustomerResolved(workspace.order);
    const { order } = workspace;

    const counterpartyCompanyId = order.companyId ?? null;
    const resolved = await this.languagePolicyService.resolveDocumentLanguage({
      counterpartyCompanyId,
      contactId: null,
      userOverride: req.language ?? null,
    });
    const { language, source: languageSource } = resolved;

    const templateData: Record<string, unknown> = {
      orderNo: order.orderNo,
      date: new Date().toISOString().slice(0, 10),
      paymentTerms: order.paymentTerms,
      incoterm: order.incoterm,
      currencyCode: order.currencyCode ?? 'USD',
      totalAmount: order.totalAmount,
      rfqNo: order.linkedRfqNo,
      quotationNo: order.linkedQuotationId ? workspace.linkedQuotation?.quotationNo : null,
      notes: (order as unknown as Record<string, unknown>)['notes'] as string ?? '',
      ourCompany,
      customer: { name: order.customerCompanyName ?? '' },
      transactionParticipants: participantDocumentDetails(order.participants, language),
      lines: workspace.lines.map((line, idx) => ({
        lineNo: idx + 1,
        description: line.productName || line.requestedText || '',
        quantity: line.quantity,
        uom: line.uom ?? '',
        unitPrice: line.unitPrice,
        lineTotal: line.lineTotal,
        currencyCode: order.currencyCode ?? 'USD',
      })),
    };

    return {
      language,
      languageSource,
      templateData,
      buildTitle: (version) => {
        const typeLabel = DOC_TYPE_LABELS[language]?.[req.documentType] ?? req.documentType.toUpperCase();
        return `${typeLabel} ${order.orderNo} (${language.toUpperCase()}) v${version}`;
      },
      entityLabel: order.orderNo,
      counterpartyName: order.customerCompanyName ?? null,
      sourceRevisionId: null,
      sourceRevisionNo: null,
      buildRenderSnapshot: (generatedAt, version) => ({
        language,
        documentType: req.documentType,
        referenceNo: order.orderNo,
        version,
        generatedAt,
        ourCompany: {
          name: ourCompany.name,
          address: ourCompany.address,
          phone: ourCompany.phone,
          email: ourCompany.email,
          taxId: ourCompany.taxId,
        },
        counterpartyName: order.customerCompanyName ?? null,
        details: participantDocumentDetails(order.participants, language),
        currencyCode: order.currencyCode ?? 'USD',
        incoterm: order.incoterm ?? undefined,
        paymentTerms: order.paymentTerms ?? undefined,
        totalAmount: `${order.currencyCode ?? 'USD'} ${order.totalAmount}`,
        notes:
          ((order as unknown as Record<string, unknown>)['notes'] as string) ||
          undefined,
        lines: workspace.lines.map((line) => ({
          description: line.productName || line.requestedText || '',
          quantity: String(line.quantity),
          uom: line.uom ?? '',
          unitPrice:
            line.unitPrice == null
              ? undefined
              : `${order.currencyCode ?? 'USD'} ${line.unitPrice}`,
          lineTotal:
            line.lineTotal == null
              ? undefined
              : `${order.currencyCode ?? 'USD'} ${line.lineTotal}`,
        })),
      }),
      afterGenerate: async (actor) => {
        try {
          await this.salesOrdersService.updateDocumentLegalStatus(entityId, { documentStatusLegal: 'issued' }, actor);
        } catch (e) {
          console.warn('[document-generation] Failed to update documentStatusLegal for sales_order', entityId, e);
        }
      },
    };
  }

  private async buildShipmentContext(
    entityId: string,
    req: GenerateDocumentRequest,
    ourCompany: OurCompanyProfile,
  ): Promise<EntityDocContext> {
    const workspace = await this.logisticsService.getShipmentWorkspace(entityId);
    const { shipment } = workspace;

    const resolved = await this.languagePolicyService.resolveDocumentLanguage({
      counterpartyCompanyId: null,
      contactId: null,
      userOverride: req.language ?? null,
    });
    const { language, source: languageSource } = resolved;

    const customerName = workspace.linkedSalesOrder?.customerCompanyName ?? '';

    const templateData: Record<string, unknown> = {
      shipmentNo: shipment.shipmentNo,
      trackingRef: shipment.trackingRef ?? '',
      date: new Date().toISOString().slice(0, 10),
      mode: shipment.mode,
      carrierName: shipment.carrierName,
      fromLocation: shipment.fromLocation,
      toLocation: shipment.toLocation,
      etd: '',
      eta: shipment.etaDate ?? '',
      etaDate: shipment.etaDate ?? '',
      ourCompany,
      counterparty: { legalName: customerName },
      customer: { name: customerName },
      linkedOrderNo: workspace.linkedSalesOrder?.orderNo ?? '',
      billOfLadingNo: shipment.billOfLadingNo ?? '',
      vesselName: shipment.vesselName ?? '',
      voyageNo: shipment.voyageNo ?? '',
      portOfLoading: shipment.portOfLoading ?? '',
      portOfDischarge: shipment.portOfDischarge ?? '',
      containerNo: shipment.containerNo ?? '',
      awbNo: shipment.awbNo ?? '',
      airline: shipment.airline ?? '',
      departureAirport: shipment.departureAirport ?? '',
      arrivalAirport: shipment.arrivalAirport ?? '',
      packaging: workspace.packaging ?? [],
      loads: workspace.loads.map((load) => ({
        loadRef: load.loadRef,
        lines: [{ description: load.productName ?? '', quantity: load.quantity, uom: load.uom ?? '' }],
      })),
      lines: workspace.loads.map((load, idx) => ({
        lineNo: idx + 1,
        productName: load.productName ?? load.description ?? '',
        description: load.productName ?? load.description ?? '',
        itemCode: load.productId ?? '',
        quantity: load.quantity,
        uom: load.uom ?? '',
        netWeight: '',
        grossWeight: '',
        dimensions: '',
        unitPrice: '',
        lineTotal: '',
        vatRate: '',
        vatAmount: '',
      })),
    };

    const detailLabels = DOCUMENT_DETAIL_LABELS[language];
    const packagingSummary = workspace.packaging
      .map((unit) =>
        [
          unit.label || unit.type,
          unit.weightKg == null ? null : `${unit.weightKg} kg`,
          unit.lengthCm != null &&
          unit.widthCm != null &&
          unit.heightCm != null
            ? `${unit.lengthCm}×${unit.widthCm}×${unit.heightCm} cm`
            : null,
        ]
          .filter(Boolean)
          .join(' · '),
      )
      .filter(Boolean)
      .join('; ');
    const shipmentDetails = [
      { label: detailLabels.mode, value: shipment.mode },
      { label: detailLabels.carrier, value: shipment.carrierName },
      { label: detailLabels.from, value: shipment.fromLocation },
      { label: detailLabels.to, value: shipment.toLocation },
      { label: detailLabels.eta, value: shipment.etaDate ?? '' },
      { label: detailLabels.tracking, value: shipment.trackingRef ?? '' },
      {
        label: detailLabels.billOfLading,
        value: shipment.billOfLadingNo ?? '',
      },
      { label: detailLabels.awb, value: shipment.awbNo ?? '' },
      { label: detailLabels.vessel, value: shipment.vesselName ?? '' },
      { label: detailLabels.voyage, value: shipment.voyageNo ?? '' },
      {
        label: detailLabels.portOfLoading,
        value: shipment.portOfLoading ?? '',
      },
      {
        label: detailLabels.portOfDischarge,
        value: shipment.portOfDischarge ?? '',
      },
      { label: detailLabels.container, value: shipment.containerNo ?? '' },
      { label: detailLabels.airline, value: shipment.airline ?? '' },
      {
        label: detailLabels.departureAirport,
        value: shipment.departureAirport ?? '',
      },
      {
        label: detailLabels.arrivalAirport,
        value: shipment.arrivalAirport ?? '',
      },
      { label: detailLabels.packaging, value: packagingSummary },
    ].filter((detail) => detail.value.trim().length > 0);

    return {
      language,
      languageSource,
      templateData,
      buildTitle: (version) => {
        const typeLabel = DOC_TYPE_LABELS[language]?.[req.documentType] ?? req.documentType.toUpperCase();
        return `${typeLabel} ${shipment.shipmentNo} (${language.toUpperCase()}) v${version}`;
      },
      entityLabel: shipment.shipmentNo,
      counterpartyName: customerName || null,
      sourceRevisionId: null,
      sourceRevisionNo: null,
      buildRenderSnapshot: (generatedAt, version) => ({
        language,
        documentType: req.documentType,
        referenceNo: shipment.shipmentNo,
        version,
        generatedAt,
        ourCompany: {
          name: ourCompany.name,
          address: ourCompany.address,
          phone: ourCompany.phone,
          email: ourCompany.email,
          taxId: ourCompany.taxId,
        },
        counterpartyName: customerName || null,
        details: shipmentDetails,
        notes: [
          shipment.trackingRef ? `Tracking: ${shipment.trackingRef}` : null,
          shipment.carrierName ? `Carrier: ${shipment.carrierName}` : null,
        ]
          .filter(Boolean)
          .join(' · ') || undefined,
        lines: workspace.loads.map((load) => ({
          description: load.productName ?? load.description ?? '',
          quantity: String(load.quantity),
          uom: load.uom ?? '',
        })),
      }),
    };
  }

  // ---------------------------------------------------------------------------
  // Shared helpers
  // ---------------------------------------------------------------------------

  /** Dispatch map for updating parent-entity legal status after `markAsSent`. */
  private async updateLegalStatusAfterSend(
    entityType: string,
    entityId: string,
    actor: AuthUser,
  ): Promise<void> {
    const updaters: Record<string, () => Promise<unknown>> = {
      quotation: () =>
        this.quotationsService.updateDocumentLegalStatus(entityId, { documentStatusLegal: 'sent' }, actor),
      sales_order: () =>
        this.salesOrdersService.updateDocumentLegalStatus(entityId, { documentStatusLegal: 'sent' }, actor),
    };

    const updater = updaters[entityType];
    if (!updater) return;

    try {
      await updater();
    } catch (e) {
      console.warn(`[document-generation] Failed to update documentStatusLegal to sent for ${entityType}`, entityId, e);
    }
  }

  /**
   * Resolve VAT data using priority chain:
   * documentVatRuleId > counterparty vatRuleId > country default > wildcard
   */
  private async resolveVatData(
    counterpartyCompanyId: string | null,
    subtotalNum: number,
    documentVatRuleId?: string | null,
  ): Promise<Record<string, unknown>> {
    const tenantId = this.tenantContext.getTenantId();

    // Priority 1: explicit document-level override
    if (documentVatRuleId && this.prismaService.connectionEnabled) {
      const rule = await this.prismaService.vatRule.findFirst({ where: { id: documentVatRuleId, tenantId } });
      if (rule) {
        return this.buildVatResult(subtotalNum, Number(rule.rate), rule.label);
      }
    }

    // Priority 2: counterparty-level override
    let counterpartyCountryCode: string | null = null;
    if (counterpartyCompanyId && this.prismaService.connectionEnabled) {
      const company = await this.prismaService.crmCompany.findFirst({
        where: { id: counterpartyCompanyId, tenantId },
        select: { countryCode: true, vatRuleId: true },
      });
      if (company?.vatRuleId) {
        const rule = await this.prismaService.vatRule.findFirst({ where: { id: company.vatRuleId, tenantId } });
        if (rule) {
          return this.buildVatResult(subtotalNum, Number(rule.rate), rule.label);
        }
      }
      counterpartyCountryCode = company?.countryCode ?? null;
    }

    // Priority 3: country default
    const vatRule = counterpartyCountryCode
      ? await this.vatService.getDefaultForCountry(tenantId, counterpartyCountryCode)
      : null;

    if (vatRule) {
      return this.buildVatResult(subtotalNum, Number(vatRule.rate), vatRule.label);
    }

    return this.buildVatResult(subtotalNum, 0, 'VAT 0% / Exempt');
  }

  private buildVatResult(subtotalNum: number, rate: number, label: string): Record<string, unknown> {
    if (rate > 0) {
      const vatCalc = this.vatService.calculate(subtotalNum, rate);
      return {
        vatLabel: label,
        vatRate: rate,
        vatAmount: vatCalc.vat.toFixed(2),
        subtotal: vatCalc.net.toFixed(2),
        grandTotal: vatCalc.gross.toFixed(2),
        hasVat: true,
      };
    }
    return {
      vatLabel: label || 'VAT 0% / Exempt',
      vatRate: 0,
      vatAmount: '0.00',
      subtotal: subtotalNum.toFixed(2),
      grandTotal: subtotalNum.toFixed(2),
      hasVat: false,
    };
  }

  private resolveTemplate(
    documentType: DocumentType,
    language: DocumentLanguage,
    customTemplates: DocumentTemplate[],
  ): string {
    const override = customTemplates.find(
      (c) => c.documentType === documentType && c.language === language,
    );
    if (override) return override.htmlContent;

    const defaultEntry = DEFAULT_TEMPLATES.find(
      (t) => t.documentType === documentType && t.language === language,
    );
    if (!defaultEntry) {
      throw new NotFoundException(`No template available for ${documentType}/${language}`);
    }
    return defaultEntry.htmlContent;
  }

  private async resolveOurCompany(): Promise<OurCompanyProfile> {
    const s = await this.settingsService.getCompanySettings();
    return {
      name: s.name,
      address: s.address ?? process.env.OUR_COMPANY_ADDRESS ?? '',
      phone: s.phone ?? process.env.OUR_COMPANY_PHONE ?? '',
      email: s.email ?? process.env.OUR_COMPANY_EMAIL ?? '',
      taxId: s.taxId ?? '',
      bankDetails: s.bankDetails ?? '',
      accentColor: s.accentColor ?? '#0f172a',
      font: s.font ?? 'inter',
      stampUrl: s.stampUrl ?? null,
      signatoryName: s.signatoryName ?? '',
      signatoryTitle: s.signatoryTitle ?? '',
      logoUrl: s.logoUrl ?? null,
    };
  }

  private async createPersistentArtifactWithRetry(
    entityType: string,
    entityId: string,
    documentType: DocumentType,
    language: DocumentLanguage,
    buildArtifact: (version: number) => Promise<BuiltDocumentArtifact>,
    quotationVersion?: number,
  ): Promise<BuiltDocumentArtifact> {
    const tenantId = this.tenantContext.getTenantId();

    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        return await this.prismaService.$transaction(
          async (tx) => {
            if (entityType === 'quotation') {
              await tx.$queryRaw`SELECT id FROM sales_quotations WHERE id=${entityId}::uuid AND "tenantId"=${tenantId} FOR UPDATE`;
              const quotation = await tx.salesQuotation.findFirst({ where: { id: entityId, tenantId }, select: { participantsVersion: true } });
              if (!quotation || quotation.participantsVersion !== quotationVersion) throw new ConflictException('Quotation changed; regenerate document');
            }
            const latest = await tx.docGeneratedDocument.findFirst({
              where: { tenantId, entityType, entityId, documentType, language },
              orderBy: { version: 'desc' },
              select: { version: true },
            });
            const artifact = await buildArtifact((latest?.version ?? 0) + 1);
            const { doc, pdfContent, renderSnapshot } = artifact;
            await tx.docGeneratedDocument.create({
              data: {
                id: doc.id,
                tenantId,
                entityType: doc.entityType,
                entityId: doc.entityId,
                documentType: doc.documentType,
                language: doc.language,
                version: doc.version,
                title: doc.title,
                htmlContent: doc.htmlContent,
                sendStatus: doc.sendStatus,
                sentAt: null,
                createdByLogin: doc.createdByLogin,
                documentLanguageSource: doc.documentLanguageSource,
                legalSnapshotJson:
                  doc.legalSnapshotJson as unknown as Prisma.InputJsonValue,
                sourceRevisionId: doc.sourceRevisionId,
                sourceRevisionNo: doc.sourceRevisionNo,
                renderSnapshotJson: renderSnapshot as unknown as Prisma.InputJsonValue,
                pdfContent: new Uint8Array(pdfContent),
                artifactSha256: doc.artifactSha256,
                artifactSize: doc.artifactSize,
                createdAt: new Date(doc.createdAt),
              },
            });
            return artifact;
          },
          { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
        );
      } catch (error) {
        const code =
          typeof error === 'object' && error && 'code' in error
            ? String(error.code)
            : null;
        if (attempt < 3 && (code === 'P2002' || code === 'P2034')) continue;
        throw error;
      }
    }

    throw new Error('Failed to allocate generated document version');
  }

  private nextCachedVersionFor(
    generatedDocuments: GeneratedDocument[],
    entityType: string,
    entityId: string,
    documentType: string,
    language: string,
  ): number {
    const existing = generatedDocuments.filter(
      (d) =>
        d.entityType === entityType &&
        d.entityId === entityId &&
        d.documentType === documentType &&
        d.language === language,
    );
    return Math.max(0, ...existing.map((doc) => doc.version)) + 1;
  }

  // ---------------------------------------------------------------------------
  // Init / persistence
  // ---------------------------------------------------------------------------

  private async seedDefaultTemplatesIfNeeded(): Promise<void> {
    const count = await this.prismaService.docDocumentTemplate.count();
    if (count > 0 || process.env.DATABASE_BASELINE_SEED === 'false') return;

    for (const t of DEFAULT_TEMPLATES) {
      await this.prismaService.docDocumentTemplate.upsert({
        where: { tenantId_documentType_language: { tenantId: this.tenantContext.getTenantId(), documentType: t.documentType, language: t.language } },
        update: {},
        create: {
          tenantId: this.tenantContext.getTenantId(),
          documentType: t.documentType,
          language: t.language,
          name: t.name,
          htmlContent: t.htmlContent,
          isDefault: true,
        },
      });
    }
  }

  private async loadTemplatesFromPrisma(
    tenantId: string,
  ): Promise<DocumentTemplate[]> {
    const rows = await this.prismaService.docDocumentTemplate.findMany({
      where: { tenantId, isDefault: false },
    });
    return rows.map((r) => ({
      id: r.id,
      documentType: r.documentType as DocumentType,
      language: r.language as DocumentLanguage,
      name: r.name,
      htmlContent: r.htmlContent,
      isDefault: r.isDefault,
      updatedAt: r.updatedAt.toISOString(),
    }));
  }

  private async loadGeneratedFromPrisma(
    tenantId: string,
  ): Promise<GeneratedDocument[]> {
    const rows = await this.prismaService.docGeneratedDocument.findMany({
      where: { tenantId },
      orderBy: { createdAt: 'desc' },
      take: 500,
      select: GENERATED_DOCUMENT_SELECT,
    });
    return rows.map((row) => this.mapGeneratedDocument(row));
  }

  private mapGeneratedDocument(row: GeneratedDocumentRow): GeneratedDocument {
    return {
      id: row.id,
      entityType: row.entityType,
      entityId: row.entityId,
      documentType: row.documentType as DocumentType,
      language: row.language as DocumentLanguage,
      version: row.version,
      title: row.title,
      htmlContent: row.htmlContent,
      sendStatus: row.sendStatus as 'created' | 'sent',
      sentAt: row.sentAt?.toISOString() ?? null,
      createdByLogin: row.createdByLogin,
      documentLanguageSource:
        (row.documentLanguageSource as DocumentLanguageSource) ??
        'user_selected',
      legalSnapshotJson: row.legalSnapshotJson
        ? (row.legalSnapshotJson as unknown as LegalSnapshot)
        : undefined,
      sourceRevisionId: row.sourceRevisionId,
      sourceRevisionNo: row.sourceRevisionNo,
      artifactSha256: row.artifactSha256,
      artifactSize: row.artifactSize,
      createdAt: row.createdAt.toISOString(),
    };
  }
}
