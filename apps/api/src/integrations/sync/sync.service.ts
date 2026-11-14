import { BadRequestException, ConflictException, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { CompaniesService } from '../../companies/companies.service';
import { ICountClient, validICountClientId } from '../icount/icount.client';
import {
  mapICountClientToCompany,
  mapICountDocToFiscal,
  mapICountItemToProduct,
  mapICountSupplierToCompany,
  mergeICountClientIntoCompany,
  mergeICountItemIntoProduct,
} from '../icount/icount.mapper';
import { IntegrationConfigService } from '../config/integration-config.service';
import { icountFinancialState } from '../icount/icount-document';
import type { DocumentSyncReport, SyncEntityType, SyncResult } from './sync.types';
import { syncResultConfirmed } from './sync.types';
import { ledgerHash, newClientLedgerReport, parseClientLedgerReport } from '../icount/icount-client-ledger';
import { collectClientLedger } from './icount-client-ledger-sync';
import { presentAdminLedgerLogs } from './icount-ledger-presentation';

const PROVIDER = 'icount';
const DETAIL_CONCURRENCY = 4;

function syncFailureCode(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  return /^ICOUNT_[A-Z_]+$/.test(message) ? message : 'ICOUNT_SYNC_FAILED';
}

class InterruptedDocumentSyncError extends Error {
  constructor(readonly result: SyncResult, readonly countsExact: boolean) {
    super(result.errorNote);
  }
}

@Injectable()
export class SyncService {
  private readonly logger = new Logger(SyncService.name);
  private readonly runningTenants = new Set<string>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly icountClient: ICountClient,
    private readonly configService: IntegrationConfigService,
    private readonly companiesService: CompaniesService,
  ) {}

  // ── Orchestrator ──────────────────────────────────────────────────────────

  async runSync(
    tenantId: string,
    entities: SyncEntityType[] = ['clients', 'suppliers', 'products', 'documents'],
    fromDate?: string,
  ): Promise<SyncResult[]> {
    if (!Array.isArray(entities) || entities.length === 0 || entities.length > 4 ||
        entities.some((entity) => !['clients', 'suppliers', 'products', 'documents'].includes(entity)) ||
        new Set(entities).size !== entities.length ||
        (fromDate !== undefined && (!/^\d{4}-\d{2}-\d{2}$/.test(fromDate) || !Number.isFinite(Date.parse(fromDate))))) {
      throw new BadRequestException('Invalid sync entities or fromDate');
    }
    // Supported deployment has one API/SyncService instance. This fence covers
    // the entire run, including slow provider calls; it has no expiring lease.
    if (this.runningTenants.has(tenantId)) throw new ConflictException({ code: 'SYNC_ALREADY_RUNNING', message: 'ICOUNT_SYNC_ALREADY_RUNNING' });
    this.runningTenants.add(tenantId);
    try { return await this.runExclusiveSync(tenantId, entities, fromDate); }
    finally { this.runningTenants.delete(tenantId); }
  }

  private async runExclusiveSync(tenantId: string, entities: SyncEntityType[], fromDate?: string): Promise<SyncResult[]> {
    let session: import('../icount/icount.client').ICountSession | undefined;

    const results: SyncResult[] = [];

    for (const entity of entities) {
      const log = await this.prisma.externalSyncLog.create({
        data: { tenantId, provider: PROVIDER, entityType: entity, status: 'running' },
      });

      let result: SyncResult | undefined;
      const startedAt = Date.now();

      try {
        session ??= await this.icountClient.authenticate(await this.configService.getCredentials(tenantId, PROVIDER));
        switch (entity) {
          case 'clients':
            result = await this.syncClients(tenantId, session);
            break;
          case 'suppliers':
            result = await this.syncSuppliers(tenantId, session);
            break;
          case 'products':
            result = await this.syncProducts(tenantId, session);
            break;
          case 'documents':
            result = await this.syncDocuments(tenantId, session, log.id, fromDate);
            // The external statement stage is outside IC-R1's bounded document transactions.
            // Its failures retain the already committed document effects and progress.
            result.report!.clientLedger = newClientLedgerReport(result.report!.fromDate, result.report!.throughDate);
            await this.prisma.externalSyncLog.update({ where: { id: log.id }, data: {
              reportJson: { ...result.report, outcome: 'incomplete' } as unknown as Prisma.InputJsonValue,
            } });
            result.report!.clientLedger = await collectClientLedger(this.prisma, this.icountClient, session, tenantId,
              result.report!.fromDate, result.report!.throughDate);
            result.report!.clientLedger.phase = 'summary_persisted';
            await this.prisma.externalSyncLog.update({ where: { id: log.id }, data: {
              reportJson: { ...result.report, outcome: 'incomplete' } as unknown as Prisma.InputJsonValue,
            } });
            const stored = await this.prisma.externalSyncLog.findFirst({ where: { id: log.id, tenantId }, select: { reportJson: true } });
            const savedReport = stored?.reportJson as Record<string, unknown> | undefined;
            const savedLedger = parseClientLedgerReport(savedReport?.clientLedger);
            if (!savedLedger || ledgerHash(savedLedger) !== ledgerHash(result.report!.clientLedger)) throw new Error('ICOUNT_LEDGER_RECEIPT_INVALID');
            result.report!.clientLedger.phase = 'verified';
            result.durationMs = Date.now() - startedAt;
            break;
          default:
            throw new Error(`Unknown entity type: ${entity}`);
        }

        await this.prisma.externalSyncLog.update({
          where: { id: log.id },
          data: {
            status: result.recordsFailed ? 'partial' : 'done',
            errorNote: result.errorNote ?? null,
            recordsTotal: result.recordsTotal,
            recordsCreated: result.recordsCreated,
            recordsUpdated: result.recordsUpdated,
            recordsSkipped: result.recordsSkipped,
            ...(result.report ? { reportJson: result.report as unknown as Prisma.InputJsonValue } : {}),
            finishedAt: new Date(),
          },
        });
        result.receiptPersisted = true;
      } catch (err: unknown) {
        // Provider errors may contain account data; persist a bounded machine code only.
        const errorNote = syncFailureCode(err);
        this.logger.error(`Sync ${entity} failed: ${errorNote}`);
        result = err instanceof InterruptedDocumentSyncError ? err.result : result ? {
          ...result, errorNote, durationMs: Date.now() - startedAt,
          ...(result.report ? { report: { ...result.report, outcome: 'incomplete' as const, durationMs: Date.now() - startedAt,
            writeProgress: { phase: 'interrupted' as const, committedCreated: result.recordsCreated, committedUpdated: result.recordsUpdated,
              pending: Math.max(0, result.recordsTotal - result.recordsCreated - result.recordsUpdated - result.recordsSkipped),
              countsExact: true, failedDocument: null, recovery: 'retry_full_source_scan' as const } } } : {}),
        } : {
          entityType: entity,
          provider: PROVIDER,
          recordsTotal: 0,
          recordsCreated: 0,
          recordsUpdated: 0,
          recordsSkipped: 0,
          errorNote,
          durationMs: Date.now() - startedAt,
        };
        const countsExact = !(err instanceof InterruptedDocumentSyncError) || err.countsExact;
        try {
          await this.prisma.externalSyncLog.update({
            where: { id: log.id },
            data: {
              status: 'failed', errorNote: countsExact ? errorNote : 'ICOUNT_SYNC_PERSISTENCE_UNKNOWN', finishedAt: new Date(),
              // A lost transaction acknowledgement may already have committed a
              // newer progress receipt. Never overwrite it with a lower bound.
              ...(countsExact ? {
                recordsTotal: result.recordsTotal, recordsCreated: result.recordsCreated,
                recordsUpdated: result.recordsUpdated, recordsSkipped: result.recordsSkipped,
                ...(result.report ? { reportJson: result.report as unknown as Prisma.InputJsonValue } : {}),
              } : {}),
            },
          });
          result.receiptPersisted = countsExact;
        } catch {
          result.receiptPersisted = false;
          this.logger.error('ICOUNT_SYNC_RECEIPT_PERSISTENCE_FAILED');
        }
      }

      results.push(result);
    }

    if (results.every(syncResultConfirmed)) await this.configService.touchLastSync(tenantId, PROVIDER);
    if (entities.includes('clients') || entities.includes('suppliers')) await this.companiesService.reloadFromPrisma();
    return results;
  }

  // ── Clients ───────────────────────────────────────────────────────────────

  private async syncClients(tenantId: string, session: import('../icount/icount.client').ICountSession): Promise<SyncResult> {
    const t0 = Date.now();
    const res = await this.icountClient.getClients(session);
    if (res.status !== true || !res.clients) throw new Error('ICOUNT_CLIENTS_FETCH_FAILED');
    const listClients = Array.isArray(res.clients)
      ? res.clients
      : Object.values(res.clients ?? {});

    // A failed detail read cannot fall back to the short list record: that
    // would erase existing CRM fields. Bound reads and leave that client alone.
    let next = 0;
    const details = new Array<import('../icount/icount.types').ICountClient | null>(listClients.length).fill(null);
    const worker = async () => {
      while (next < listClients.length) {
        const index = next++;
        const lc = listClients[index];
        const requestedId = validICountClientId(lc?.client_id);
        if (!lc || !requestedId) continue;
        try {
          const detail = await this.icountClient.getClientById(session, requestedId);
          const returnedId = validICountClientId(detail.client?.client_id);
          if (detail.status === true && detail.client && returnedId && returnedId === requestedId &&
              (detail.client.company_name?.trim() || detail.client.client_name?.trim())) details[index] = { ...detail.client, client_id: returnedId };
        } catch {
          // No provider reason, client identifier or response enters a receipt.
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(DETAIL_CONCURRENCY, listClients.length) }, worker));
    const clients = details.filter((client): client is NonNullable<typeof client> => client !== null);
    const failed = listClients.length - clients.length;

    let created = 0;
    let updated = 0;
    let skipped = 0;

    for (const c of clients) {
      const existing = await this.prisma.crmCompany.findFirst({
        where: {
          tenantId,
          externalId: c.client_id,
          externalSource: 'icount',
        },
      });

      if (!existing) {
        // Try to match by taxId before creating new
        const taxId = c.vat_id ?? c.vat_number;
        const byTax = taxId
          ? await this.prisma.crmCompany.findFirst({ where: { tenantId, taxId } })
          : null;

        if (byTax) {
          if (byTax.locallyModified) {
            skipped++;
            continue;
          }
          await this.prisma.crmCompany.update({
            where: { id: byTax.id },
            data: {
              externalId: c.client_id,
              externalSource: 'icount',
              ...mergeICountClientIntoCompany(byTax as Record<string, unknown>, c),
            },
          });
          // Ensure customer role
          await this.ensureRole(byTax.id, 'customer');
          updated++;
        } else {
          const data = mapICountClientToCompany(c, tenantId);
          const company = await this.prisma.crmCompany.create({ data });
          await this.ensureRole(company.id, 'customer');
          created++;
        }
      } else {
        if (existing.locallyModified) {
          skipped++;
          continue;
        }
        await this.prisma.crmCompany.update({
          where: { id: existing.id },
          data: mergeICountClientIntoCompany(existing as Record<string, unknown>, c),
        });
        await this.ensureRole(existing.id, 'customer');
        updated++;
      }
    }

    this.logger.log(`Sync clients: total=${listClients.length} created=${created} updated=${updated} skipped=${skipped} failed=${failed}`);
    return {
      entityType: 'clients',
      provider: PROVIDER,
      recordsTotal: listClients.length,
      recordsCreated: created,
      recordsUpdated: updated,
      recordsSkipped: skipped,
      ...(failed ? { recordsFailed: failed, errorNote: 'ICOUNT_CLIENT_DETAIL_INCOMPLETE' } : {}),
      durationMs: Date.now() - t0,
    };
  }

  // ── Suppliers ─────────────────────────────────────────────────────────────

  private async syncSuppliers(tenantId: string, session: import('../icount/icount.client').ICountSession): Promise<SyncResult> {
    const t0 = Date.now();
    const res = await this.icountClient.getSuppliers(session);
    if (res.status !== true || !res.suppliers) throw new Error('ICOUNT_SUPPLIERS_FETCH_FAILED');
    const suppliers = Array.isArray(res.suppliers)
      ? res.suppliers
      : Object.values(res.suppliers ?? {});

    let created = 0;
    let updated = 0;
    let skipped = 0;

    for (const s of suppliers) {
      const existing = await this.prisma.crmCompany.findFirst({
        where: { tenantId, externalId: `sup_${s.supplier_id}`, externalSource: 'icount' },
      });

      if (!existing) {
        const byTax = s.vat_number
          ? await this.prisma.crmCompany.findFirst({ where: { tenantId, taxId: s.vat_number } })
          : null;

        if (byTax) {
          if (byTax.locallyModified) { skipped++; continue; }
          await this.prisma.crmCompany.update({
            where: { id: byTax.id },
            data: { externalId: `sup_${s.supplier_id}`, externalSource: 'icount', externalSyncedAt: new Date() },
          });
          await this.ensureRole(byTax.id, 'supplier');
          updated++;
        } else {
          const data = mapICountSupplierToCompany(s, tenantId);
          data.externalId = `sup_${s.supplier_id}`; // prefix to avoid id collision with clients
          const company = await this.prisma.crmCompany.create({ data });
          await this.ensureRole(company.id, 'supplier');
          created++;
        }
      } else {
        if (existing.locallyModified) { skipped++; continue; }
        await this.prisma.crmCompany.update({
          where: { id: existing.id },
          data: { externalSyncedAt: new Date() },
        });
        await this.ensureRole(existing.id, 'supplier');
        updated++;
      }
    }

    this.logger.log(`Sync suppliers: total=${suppliers.length} created=${created} updated=${updated} skipped=${skipped}`);
    return {
      entityType: 'suppliers',
      provider: PROVIDER,
      recordsTotal: suppliers.length,
      recordsCreated: created,
      recordsUpdated: updated,
      recordsSkipped: skipped,
      durationMs: Date.now() - t0,
    };
  }

  // ── Products ──────────────────────────────────────────────────────────────

  private async syncProducts(tenantId: string, session: import('../icount/icount.client').ICountSession): Promise<SyncResult> {
    const t0 = Date.now();
    const res = await this.icountClient.getItems(session);
    if (res.status !== true || !res.items) throw new Error('ICOUNT_PRODUCTS_FETCH_FAILED');
    const items = Array.isArray(res.items)
      ? res.items
      : Object.values(res.items ?? {});

    let created = 0;
    let updated = 0;
    let skipped = 0;

    for (const item of items) {
      const existing = await this.prisma.catalogProduct.findFirst({
        where: { tenantId, externalId: item.item_id, externalSource: 'icount' },
      });

      if (!existing) {
        // Try to match by sku/internalCode
        const bySku = item.sku
          ? await this.prisma.catalogProduct.findFirst({ where: { tenantId, internalCode: item.sku } })
          : null;

        if (bySku) {
          if (bySku.locallyModified) { skipped++; continue; }
          await this.prisma.catalogProduct.update({
            where: { id: bySku.id },
            data: {
              externalId: item.item_id,
              externalSource: 'icount',
              ...mergeICountItemIntoProduct(bySku as Record<string, unknown>, item),
            },
          });
          updated++;
        } else {
          await this.prisma.catalogProduct.create({
            data: mapICountItemToProduct(item, tenantId),
          });
          created++;
        }
      } else {
        if (existing.locallyModified) { skipped++; continue; }
        await this.prisma.catalogProduct.update({
          where: { id: existing.id },
          data: mergeICountItemIntoProduct(existing as Record<string, unknown>, item),
        });
        updated++;
      }
    }

    this.logger.log(`Sync products: total=${items.length} created=${created} updated=${updated} skipped=${skipped}`);
    return {
      entityType: 'products',
      provider: PROVIDER,
      recordsTotal: items.length,
      recordsCreated: created,
      recordsUpdated: updated,
      recordsSkipped: skipped,
      durationMs: Date.now() - t0,
    };
  }

  // ── Fiscal documents ──────────────────────────────────────────────────────

  private async syncDocuments(tenantId: string, session: import('../icount/icount.client').ICountSession, logId: string, fromDate?: string): Promise<SyncResult> {
    const t0 = Date.now();
    // Sync ALL document types — no filter, let iCount return everything
    const res = await this.icountClient.getDocuments(session, undefined, fromDate);
    if (res.status !== true || !res.docs) throw new Error('ICOUNT_DOCUMENTS_FETCH_FAILED');
    const docs = Array.isArray(res.docs)
      ? res.docs
      : Object.values(res.docs ?? {});
    const throughDate = res.scanThroughDate ?? new Date().toISOString().slice(0, 10);

    let created = 0;
    const skipped = 0;
    let updated = 0;
    let transactionPending = false;
    let failedDocument: { docType: string; docNo: string } | null = null;
    const partialReport = (phase: 'applying' | 'interrupted', countsExact: boolean): DocumentSyncReport => ({
      version: 1, scope: 'imported_document_mirror', nativeLedgerCompared: false,
      fromDate: fromDate ?? '1900-01-01', throughDate,
      outcome: 'incomplete', sourceCount: docs.length, durationMs: Date.now() - t0,
      localCount: null, missingCount: null, unexpectedCount: null, unknownFinancialCount: null, documentMismatchCount: null,
      differences: [], writeProgress: { phase, committedCreated: created, committedUpdated: updated,
        pending: countsExact ? Math.max(0, docs.length - created - updated) : null, countsExact, failedDocument,
        recovery: 'retry_full_source_scan' },
    });

    try {
      await this.prisma.externalSyncLog.update({ where: { id: logId }, data: {
        recordsTotal: docs.length, reportJson: partialReport('applying', true) as unknown as Prisma.InputJsonValue,
      } });

      for (const doc of docs) {
        failedDocument = { docType: (doc.sourceDocType ?? String(doc.doc_type)).slice(0, 32), docNo: doc.doc_no.slice(0, 64) };
        transactionPending = true;
        const effect = await this.prisma.$transaction(async (tx) => {
          const exact = await tx.fiscalDocument.findUnique({
            where: { tenantId_provider_externalId: { tenantId, provider: 'icount', externalId: doc.doc_id } },
          });
          if (exact && exact.tenantId !== tenantId) throw new Error('ICOUNT_DOCUMENT_TENANT_COLLISION');
          const mapped = mapICountDocToFiscal(doc, tenantId);
          const legacy = exact ? [] : await tx.fiscalDocument.findMany({
            where: { tenantId, provider: PROVIDER, docNo: mapped.docNo, docType: mapped.docType }, take: 2,
          });
          if (legacy.length > 1) throw new Error('ICOUNT_DOCUMENT_IDENTITY_AMBIGUOUS');
          const existing = exact ?? legacy[0];

          // Link to CrmCompany by iCount client_id
          const company = doc.client_id
            ? await tx.crmCompany.findFirst({
                where: { tenantId, externalId: doc.client_id, externalSource: 'icount' },
                select: { id: true },
              })
            : null;

          if (existing) {
            // The importer owns provider data, never native order/finance links or identity.
            const changed = await tx.fiscalDocument.updateMany({
              where: { id: existing.id, tenantId },
              data: {
                docType: mapped.docType, docNo: mapped.docNo, companyName: mapped.companyName,
                companyId: existing.entityId ? existing.companyId : company?.id ?? existing.companyId,
                currencyCode: mapped.currencyCode, totalAmount: mapped.totalAmount,
                vatAmount: mapped.vatAmount, issuedAt: mapped.issuedAt, status: mapped.status,
                rawJson: mapped.rawJson,
              },
            });
            if (changed.count !== 1) throw new Error('ICOUNT_DOCUMENT_CHANGED_DURING_SYNC');
          } else {
            await tx.fiscalDocument.create({ data: { ...mapped, companyId: company?.id ?? null } });
          }
          const nextCreated = created + (existing ? 0 : 1), nextUpdated = updated + (existing ? 1 : 0);
          const progress = partialReport('applying', true);
          progress.writeProgress = { ...progress.writeProgress!, committedCreated: nextCreated, committedUpdated: nextUpdated,
            pending: docs.length - nextCreated - nextUpdated, failedDocument: null };
          // One document and its progress receipt commit together. This is bounded
          // per row, not an all-history transaction held across provider requests.
          await tx.externalSyncLog.update({ where: { id: logId }, data: {
            recordsTotal: docs.length, recordsCreated: nextCreated, recordsUpdated: nextUpdated,
            reportJson: progress as unknown as Prisma.InputJsonValue,
          } });
          return { created: nextCreated, updated: nextUpdated };
        });
        transactionPending = false;
        created = effect.created;
        updated = effect.updated;
      }
      failedDocument = null;
      const periodStart = fromDate ?? '1900-01-01';
      const local = await this.prisma.fiscalDocument.findMany({
        where: { tenantId, provider: PROVIDER, issuedAt: { gte: new Date(periodStart), lt: new Date(Date.parse(throughDate) + 86400000) } },
        select: { id: true, externalId: true, docNo: true, docType: true, companyId: true, currencyCode: true, totalAmount: true, status: true, rawJson: true },
      });
      const key = (docType: string, docNo: string) => `${docType}:${docNo}`;
      const sourceKeys = new Set(docs.map((doc) => key(mapICountDocToFiscal(doc, tenantId).docType, doc.doc_no)));
      const localKeys = new Set(local.map((doc) => key(doc.docType, doc.docNo)));
      const localByKey = new Map(local.map((doc) => [key(doc.docType, doc.docNo), doc]));
      const unknownFinancialKeys = new Set<string>();
      let documentMismatchCount = local.length - localKeys.size;
      const sourceAmounts = new Map<string, Prisma.Decimal>();
      const localAmounts = new Map<string, Prisma.Decimal>();
      const add = (target: Map<string, Prisma.Decimal>, group: string, raw: unknown, documentKey: string) => {
        const financial = icountFinancialState(raw);
        let amount: Prisma.Decimal;
        if (financial.cancellation === 'cancelled') amount = new Prisma.Decimal(0);
        else {
          if (financial.cancellation !== 'active' || financial.remainingAmount === null) { unknownFinancialKeys.add(documentKey); return; }
          amount = new Prisma.Decimal(financial.remainingAmount);
        }
        target.set(group, (target.get(group) ?? new Prisma.Decimal(0)).add(amount));
      };
      for (const doc of docs) {
        const mapped = mapICountDocToFiscal(doc, tenantId);
        const documentKey = key(mapped.docType, doc.doc_no);
        add(sourceAmounts, JSON.stringify([doc.client_id ?? null, doc.currency]), doc, documentKey);
        const saved = localByKey.get(documentKey);
        if (saved && (saved.status !== mapped.status || saved.currencyCode !== mapped.currencyCode || !saved.totalAmount.eq(mapped.totalAmount) ||
            JSON.stringify(icountFinancialState(saved.rawJson)) !== JSON.stringify(icountFinancialState(doc)))) documentMismatchCount++;
      }
      // Resolve local company IDs through the same provider client identities used by the source set.
      const companies = await this.prisma.crmCompany.findMany({
        where: { tenantId, externalSource: PROVIDER }, select: { id: true, externalId: true, displayName: true },
      });
      const clients = new Map(companies.map((company) => [company.id, company.externalId]));
      const companyByClient = new Map(companies.map((company) => [company.externalId, company.id]));
      const companyNames = new Map(companies.map((company) => [company.externalId, company.displayName]));
      for (const doc of local) add(localAmounts, JSON.stringify([doc.companyId ? clients.get(doc.companyId) ?? null : null, doc.currencyCode]), doc.rawJson, key(doc.docType, doc.docNo));
      const differences: DocumentSyncReport['differences'] = [];
      for (const group of new Set([...sourceAmounts.keys(), ...localAmounts.keys()])) {
        const source = sourceAmounts.get(group) ?? new Prisma.Decimal(0), saved = localAmounts.get(group) ?? new Prisma.Decimal(0);
        if (!source.eq(saved)) {
          const [clientId, currencyCode] = JSON.parse(group) as [string | null, string];
          differences.push({ companyId: companyByClient.get(clientId) ?? null, companyName: companyNames.get(clientId) ?? null, currencyCode,
            sourceRemaining: source.toFixed(2), localRemaining: saved.toFixed(2) });
        }
      }
      const missingCount = [...sourceKeys].filter((entry) => !localKeys.has(entry)).length;
      const unexpectedCount = [...localKeys].filter((entry) => !sourceKeys.has(entry)).length;
      const report: DocumentSyncReport = {
        version: 1, scope: 'imported_document_mirror', nativeLedgerCompared: false,
        fromDate: periodStart, throughDate, sourceCount: docs.length, localCount: local.length,
        missingCount, unexpectedCount, unknownFinancialCount: unknownFinancialKeys.size, documentMismatchCount,
        outcome: missingCount || unexpectedCount || differences.length || documentMismatchCount ? 'mismatch' : unknownFinancialKeys.size ? 'incomplete' : 'matched',
        durationMs: Date.now() - t0,
        differences: differences.slice(0, 100),
      };
      return {
        entityType: 'documents',
        provider: PROVIDER,
        recordsTotal: docs.length,
        recordsCreated: created,
        recordsUpdated: updated,
        recordsSkipped: skipped,
        durationMs: Date.now() - t0,
        report,
      };
    } catch (error) {
      let countsExact = !transactionPending;
      try {
        const saved = await this.prisma.externalSyncLog.findFirst({
          where: { id: logId, tenantId }, select: { recordsCreated: true, recordsUpdated: true },
        });
        if (saved) { created = saved.recordsCreated; updated = saved.recordsUpdated; countsExact = true; }
      } catch { /* Last acknowledged counts are explicitly lower bounds. */ }
      const errorNote = countsExact ? syncFailureCode(error) : 'ICOUNT_SYNC_PERSISTENCE_UNKNOWN';
      throw new InterruptedDocumentSyncError({
        entityType: 'documents', provider: PROVIDER, recordsTotal: docs.length,
        recordsCreated: created, recordsUpdated: updated, recordsSkipped: skipped,
        errorNote, durationMs: Date.now() - t0, report: partialReport('interrupted', countsExact),
      }, countsExact);
    }
  }

  // ── Helpers ───────────────────────────────────────────────────────────────

  private async ensureRole(companyId: string, roleType: string): Promise<void> {
    await this.prisma.crmCompanyRole.upsert({
      where: { companyId_roleType: { companyId, roleType } },
      create: { companyId, roleType },
      update: {},
    });
  }

  // ── Logs ──────────────────────────────────────────────────────────────────

  async getLogs(tenantId: string, limit = 50) {
    const rows = await this.prisma.externalSyncLog.findMany({
      where: { tenantId },
      orderBy: { startedAt: 'desc' },
      take: Number.isSafeInteger(limit) ? Math.max(1, Math.min(limit, 100)) : 50,
    });
    const logs = await presentAdminLedgerLogs(this.prisma, tenantId, rows);
    return logs.map((row) => row.entityType === 'clients' && row.status === 'partial'
      ? { ...row, recordsFailed: Math.max(0, row.recordsTotal - row.recordsCreated - row.recordsUpdated - row.recordsSkipped) }
      : row);
  }

  async getLatestDocumentRun(tenantId: string) {
    const row = await this.prisma.externalSyncLog.findFirst({
      where: { tenantId, provider: PROVIDER, entityType: 'documents' }, orderBy: { startedAt: 'desc' },
    });
    return row ? (await presentAdminLedgerLogs(this.prisma, tenantId, [row]))[0] : null;
  }
}
