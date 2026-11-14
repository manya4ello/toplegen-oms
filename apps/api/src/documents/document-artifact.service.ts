import { ConflictException, ForbiddenException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { Prisma, type DocPublishedArtifact } from '@prisma/client';
import type { AuthUser, PermissionCode } from '../auth/auth.types';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';
import { AttachmentsService } from '../attachments/attachments.service';
import { CompaniesService } from '../companies/companies.service';
import { AuditService } from '../users/audit.service';
import { artifactId, artifactKind, artifactMutation, artifactPrepare, type ArtifactSourceKind } from './document-artifact.dto';

type Db = Prisma.TransactionClient | PrismaService;
export interface Source {
  kind: ArtifactSourceKind; id: string; tenantId: string; updatedAt: string; fingerprint: string;
  parentType: 'sales_order' | 'company'; parentId: string; companyId: string; companyName: string;
  documentNo: string; documentType: string; title: string; provider: string | null;
  externalId: string | null; currencyCode: string | null; totalAmount: string | null;
  vatAmount: string | null; issuedAt: string | null;
}
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const unavailable = () => new NotFoundException({ code: 'DOCUMENT_ARTIFACT_UNAVAILABLE', message: 'Document artifact is unavailable' });
const conflict = () => new ConflictException({ code: 'DOCUMENT_ARTIFACT_SUPERSEDED', message: 'Document or publication changed; review the current state before confirming again' });

@Injectable()
export class DocumentArtifactService {
  constructor(private readonly db: PrismaService, private readonly context: TenantContextService,
    private readonly attachments: AttachmentsService, private readonly audit: AuditService) {}

  private tenant(actor?: AuthUser): string {
    const tenantId = this.context.getTenantId();
    if (!this.db.connectionEnabled) throw new ServiceUnavailableException('Durable document storage is unavailable');
    if (actor && actor.tenantId !== tenantId) throw unavailable();
    return tenantId;
  }

  /** The same exact eligibility and canonical ownership predicate serves all boundaries. */
  private async source(db: Db, kind: ArtifactSourceKind, id: string, tenantId: string, actor?: AuthUser, lock = false): Promise<Source> {
    if (lock) {
      if (kind === 'fiscal_document') await db.$queryRaw`SELECT id FROM fiscal_documents WHERE "tenantId"=${tenantId} AND id=${id}::uuid FOR UPDATE`;
      else await db.$queryRaw`SELECT id FROM doc_linked_documents WHERE "tenantId"=${tenantId} AND id=${id}::uuid FOR UPDATE`;
    }
    const fiscal = kind === 'fiscal_document' ? await db.fiscalDocument.findFirst({ where: { id, tenantId } }) : null;
    const linked = kind === 'linked_document' ? await db.docLinkedDocument.findFirst({ where: { id, tenantId } }) : null;
    if (kind === 'fiscal_document' && (!fiscal || fiscal.status !== 'issued' || !fiscal.companyId)) throw unavailable();
    if (kind === 'linked_document' && (!linked || linked.entityType !== 'sales_order' ||
        !['issued', 'sent', 'received'].includes(linked.status) || !['invoice', 'specification', 'packing_list'].includes(linked.documentType))) throw unavailable();
    let parentType: 'sales_order' | 'company'; let parentId: string; let companyId: string;
    if (fiscal && fiscal.entityType === null && fiscal.entityId === null) {
      parentType = 'company'; parentId = fiscal.companyId!; companyId = parentId;
    } else {
      const entityType = fiscal?.entityType ?? linked?.entityType;
      const entityId = fiscal?.entityId ?? linked?.entityId;
      if (entityType !== 'sales_order' || !entityId) throw unavailable();
      try { artifactId(entityId); } catch { throw unavailable(); }
      if (lock) await db.$queryRaw`SELECT id FROM sales_orders WHERE "tenantId"=${tenantId} AND id=${entityId}::uuid FOR UPDATE`;
      const order = await db.salesOrder.findFirst({ where: { id: entityId, tenantId } });
      if (!order?.companyId || order.origin === 'external_history' || order.status === 'historical_executed' ||
          (fiscal && order.companyId !== fiscal.companyId)) throw unavailable();
      parentType = 'sales_order'; parentId = order.id; companyId = order.companyId;
    }
    if (lock) await db.$queryRaw`SELECT id FROM crm_companies WHERE "tenantId"=${tenantId} AND id=${companyId}::uuid FOR UPDATE`;
    const company = await db.crmCompany.findFirst({ where: { id: companyId, tenantId } });
    if (!company || (actor && !CompaniesService.isVisibleTo(company, actor))) throw unavailable();
    if (actor) {
      const permissions: PermissionCode[] = kind === 'fiscal_document' ? ['balances.write', parentType === 'company' ? 'companies.read' : 'sales_order.read'] : ['sales_order.read', 'sales_order.manage'];
      if (permissions.some(permission => !actor.permissions.includes(permission))) throw new ForbiddenException('Document publication permission required');
      await this.attachments.assertDocumentParentRead(parentType, parentId, actor, db as Prisma.TransactionClient);
    }
    const identity = fiscal ? [tenantId, id, fiscal.provider, fiscal.externalId, fiscal.docType, fiscal.docNo,
      fiscal.companyId, fiscal.companyName, fiscal.entityType, fiscal.entityId, fiscal.entityNo,
      fiscal.currencyCode, fiscal.totalAmount.toString(), fiscal.vatAmount?.toString() ?? null, fiscal.issuedAt.toISOString()]
      : [tenantId, id, linked!.entityType, linked!.entityId, linked!.documentType, linked!.documentNo, linked!.title, companyId];
    return { kind, id, tenantId, updatedAt: (fiscal?.updatedAt ?? linked!.updatedAt).toISOString(), fingerprint: hash(identity),
      parentType, parentId, companyId, companyName: company.displayName,
      documentNo: fiscal?.docNo ?? linked!.documentNo, documentType: fiscal?.docType ?? linked!.documentType,
      title: fiscal ? fiscal.docType : linked!.title, provider: fiscal?.provider ?? null, externalId: fiscal?.externalId ?? null,
      currencyCode: fiscal?.currencyCode ?? null, totalAmount: fiscal?.totalAmount.toString() ?? null,
      vatAmount: fiscal?.vatAmount?.toString() ?? null, issuedAt: fiscal?.issuedAt.toISOString() ?? null };
  }

  private mapping(db: Db, source: Source) {
    return db.docPublishedArtifact.findFirst({ where: { tenantId: source.tenantId, sourceKind: source.kind, sourceId: source.id } });
  }
  private state(source: Source, row: DocPublishedArtifact | null, operationId?: string) {
    const published = Boolean(row?.attachmentId && row.sourceFingerprint === source.fingerprint);
    return { source, revision: row?.revision ?? 0, state: published ? 'check_on_download' : row ? 'unavailable' : 'unpublished',
      attachmentId: row?.attachmentId ?? null, operationId: row?.operationId ?? null,
      operationState: !operationId ? null : row?.operationId === operationId ? (published ? 'applied_current' : 'unpublished_or_unavailable') : 'unknown_or_superseded',
      publishedAt: row?.publishedAt?.toISOString() ?? null, provenance: 'operator_verified_existing_pdf' as const };
  }

  async list(kindInput: unknown, afterInput: unknown, actor: AuthUser) {
    const kind = artifactKind(kindInput); const tenantId = this.tenant(actor);
    if (kind === 'fiscal_document' ? !actor.permissions.includes('balances.write') :
        !actor.permissions.includes('sales_order.read') || !actor.permissions.includes('sales_order.manage'))
      throw new ForbiddenException('Document publication permission required');
    const after = afterInput === undefined ? undefined : artifactId(afterInput);
    const where = { tenantId, ...(after ? { id: { gt: after } } : {}) };
    const rows = kind === 'fiscal_document' ? await this.db.fiscalDocument.findMany({ where, orderBy: { id: 'asc' }, take: 50, select: { id: true } })
      : await this.db.docLinkedDocument.findMany({ where, orderBy: { id: 'asc' }, take: 50, select: { id: true } });
    const items: ReturnType<DocumentArtifactService['state']>[] = [];
    for (const row of rows) {
      try { const source = await this.source(this.db, kind, row.id, tenantId, actor); items.push(this.state(source, await this.mapping(this.db, source))); }
      catch (error) { if (!(error instanceof NotFoundException || error instanceof ForbiddenException)) throw error; }
    }
    return { items, nextCursor: rows.length === 50 ? rows[49]!.id : null };
  }

  async read(kindInput: unknown, idInput: unknown, actor: AuthUser, operationInput?: unknown) {
    const source = await this.source(this.db, artifactKind(kindInput), artifactId(idInput), this.tenant(actor), actor);
    return this.state(source, await this.mapping(this.db, source), operationInput === undefined ? undefined : artifactId(operationInput));
  }

  async candidates(kindInput: unknown, idInput: unknown, actor: AuthUser, afterInput?: unknown) {
    const source = await this.source(this.db, artifactKind(kindInput), artifactId(idInput), this.tenant(actor), actor);
    const after = afterInput === undefined ? undefined : artifactId(afterInput);
    const items = await this.db.attachment.findMany({ where: { tenantId: source.tenantId, entityType: source.parentType,
      entityId: source.parentId, uploadState: 'ready', piiErasureOperationId: null, retentionDeletionDigest: null,
      mimeType: 'application/pdf', ...(after ? { id: { gt: after } } : {}) }, orderBy: { id: 'asc' }, take: 50,
      select: { id: true, fileName: true, fileSize: true, mimeType: true } });
    return { source, items, nextCursor: items.length === 50 ? items[49]!.id : null };
  }

  async prepare(kindInput: unknown, idInput: unknown, input: unknown, actor: AuthUser) {
    const body = artifactPrepare(input);
    const kind = artifactKind(kindInput), id = artifactId(idInput), tenantId = this.tenant(actor);
    return this.db.$transaction(async tx => {
    const source = await this.source(tx, kind, id, tenantId, actor, true);
    await tx.$queryRaw`SELECT id FROM attachments WHERE "tenantId"=${tenantId} AND id=${body.attachmentId}::uuid FOR UPDATE`;
    const binary = await this.attachments.readPublishedDocumentBinary({ tenantId: source.tenantId, attachmentId: body.attachmentId,
      entityType: source.parentType, entityId: source.parentId, reviewUnhashed: true }, actor, tx);
    const row = await this.mapping(tx, source);
    return { ...this.state(source, row), confirmation: { expectedRevision: row?.revision ?? 0,
      sourceUpdatedAt: source.updatedAt, sourceFingerprint: source.fingerprint, attachmentId: binary.attachmentId,
      attachmentHash: binary.contentHash, attachmentSize: binary.fileSize },
      file: { id: binary.attachmentId, fileName: binary.fileName, size: binary.fileSize }, requiresConfirmation: true };
    });
  }

  async mutate(kindInput: unknown, idInput: unknown, input: unknown, actor: AuthUser, publish: boolean) {
    const publication = publish ? artifactMutation(input, true) : null;
    const body = publication ?? artifactMutation(input, false);
    const kind = artifactKind(kindInput), id = artifactId(idInput), tenantId = this.tenant(actor);
    // Parsing above normalizes property order before the request digest is computed.
    const requestHash = hash([actor.id, kind, id, publish, body]);
    const result = await this.db.$transaction(async tx => {
      const source = await this.source(tx, kind, id, tenantId, actor, true);
      // Source row lock serializes first insert as well as subsequent replacements.
      await tx.$queryRaw`SELECT id FROM doc_published_artifacts WHERE "tenantId"=${tenantId} AND "sourceKind"=${kind} AND "sourceId"=${id}::uuid FOR UPDATE`;
      const current = await this.mapping(tx, source);
      if (current?.operationId === body.operationId) {
        if (current.requestHash !== requestHash || current.sourceFingerprint !== source.fingerprint) throw conflict();
        if (publish) {
          if (!current.attachmentId || !current.attachmentHash || !current.attachmentSize) throw conflict();
          await this.attachments.readPublishedDocumentBinary({ tenantId, attachmentId: current.attachmentId, entityType: source.parentType,
            entityId: source.parentId, expectedHash: current.attachmentHash, expectedSize: current.attachmentSize }, actor, tx);
        } else if (current.attachmentId) throw conflict();
        return this.state(source, current, body.operationId);
      }
      const previousOperation = await tx.authAuditEvent.findFirst({ where: { tenantId, entityType: kind, entityId: id,
        action: { in: ['document_artifact.publish', 'document_artifact.unpublish'] },
        detailJson: { path: ['operationId'], equals: body.operationId } }, select: { id: true } });
      if (previousOperation) throw conflict();
      if ((current?.revision ?? 0) !== body.expectedRevision || source.updatedAt !== body.sourceUpdatedAt || source.fingerprint !== body.sourceFingerprint) throw conflict();
      let attachmentId: string | null = null, attachmentHash: string | null = null, attachmentSize: number | null = null;
      if (publication) {
        await tx.$queryRaw`SELECT id FROM attachments WHERE "tenantId"=${tenantId} AND id=${publication.attachmentId}::uuid FOR UPDATE`;
        const binary = await this.attachments.readPublishedDocumentBinary({ tenantId, attachmentId: publication.attachmentId,
          entityType: source.parentType, entityId: source.parentId, expectedHash: publication.attachmentHash, expectedSize: publication.attachmentSize }, actor, tx);
        attachmentId = binary.attachmentId; attachmentHash = binary.contentHash; attachmentSize = binary.fileSize;
      }
      const data = { attachmentId, attachmentHash, attachmentSize, sourceFingerprint: source.fingerprint,
        revision: (current?.revision ?? 0) + 1, operationId: body.operationId, requestHash, publishedBy: actor.id,
        publishedAt: publish ? new Date() : null };
      const row = current ? await tx.docPublishedArtifact.update({ where: { id: current.id }, data })
        : await tx.docPublishedArtifact.create({ data: { id: randomUUID(), tenantId, sourceKind: kind, sourceId: id,
          fiscalDocumentId: kind === 'fiscal_document' ? id : null, linkedDocumentId: kind === 'linked_document' ? id : null, ...data } });
      await this.audit.recordEventDurably({ actorUserId: actor.id, actorLogin: actor.login, action: publish ? 'document_artifact.publish' : 'document_artifact.unpublish',
        entityType: kind, entityId: id, detail: { previousRevision: current?.revision ?? 0, revision: row.revision,
          previousAttachmentId: current?.attachmentId ?? null, attachmentId, operationId: body.operationId,
          sourceFingerprint: source.fingerprint, provenance: 'operator_verified_existing_pdf' } }, randomUUID(), tx);
      return this.state(source, row, body.operationId);
    }).catch((error: unknown) => {
      if (error instanceof Prisma.PrismaClientKnownRequestError && ['P2002', 'P2034'].includes(error.code)) throw conflict();
      throw error;
    });
    this.audit.invalidateCache();
    return result;
  }

  async portalCandidate(kind: ArtifactSourceKind, id: string, tenantId: string, companyId: string): Promise<{ visible: boolean; hasArtifact: boolean }> {
    if (this.tenant() !== tenantId) throw unavailable();
    try {
      const source = await this.source(this.db, kind, artifactId(id), tenantId);
      if (source.companyId !== companyId) return { visible: false, hasArtifact: false };
      const row = await this.mapping(this.db, source);
      return { visible: true, hasArtifact: Boolean(row?.attachmentId && row.sourceFingerprint === source.fingerprint) };
    } catch (error) { if (error instanceof NotFoundException) return { visible: false, hasArtifact: false }; throw error; }
  }

  async portalRead(kind: ArtifactSourceKind, id: string, tenantId: string, companyId: string): Promise<Buffer> {
    if (this.tenant() !== tenantId) throw unavailable();
    return this.db.$transaction(async tx => {
      const source = await this.source(tx, kind, artifactId(id), tenantId, undefined, true);
      if (source.companyId !== companyId) throw unavailable();
      const row = await this.mapping(tx, source);
      if (!row?.attachmentId || !row.attachmentHash || !row.attachmentSize || row.sourceFingerprint !== source.fingerprint) throw unavailable();
      const binary = await this.attachments.readPublishedDocumentBinary({ tenantId, attachmentId: row.attachmentId,
        entityType: source.parentType, entityId: source.parentId, expectedHash: row.attachmentHash, expectedSize: row.attachmentSize }, undefined, tx);
      return binary.buffer;
    });
  }
}
