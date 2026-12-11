import {
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import {
  Prisma,
  type EmailExtractionReview,
  type EmailExtractionReviewRevision,
  type EmailExtractionEntityProposal,
} from '@prisma/client';
import type { AuthUser, PermissionCode } from '../auth/auth.types';
import { PrismaService } from '../database/prisma.service';
import { EmailConnectorAccessService } from '../email/email-connector-access.service';
import { AttachmentsService } from '../attachments/attachments.service';
import { AuditService } from '../users/audit.service';
import { companyVisibilityWhere } from '../companies/company-visibility';
import {
  INBOX_SOURCE_SCHEMA_VERSION,
  InboxExtractionSourceService,
  type InboxSourceSnapshot,
} from './extraction/inbox-extraction-source.service';
import {
  canonicalReviewJson,
  buildLegacyExtractionReviewBaseline,
  readExtractionReviewOriginal,
  type ExtractionReviewOriginal,
} from './extraction/inbox-extraction-review-snapshot';
import {
  parseReviewCommand,
  parseReviewQuery,
  type ExtractionReviewCommand,
  type ExtractionReviewQuery,
} from './extraction/inbox-extraction-review-contract';
import {
  entityProposalPayloadSchema,
  postgresUuidSchema,
  reviewFactsSchema,
  reviewStateSchema,
  type ExtractionReviewState,
  type ExtractionReviewChangedCategory,
} from './extraction/inbox-extraction-review.types';
import {
  projectSenderReceipt,
  senderMetadataHash,
  matchingStaleness,
  readMatchingReceipt,
} from './extraction/inbox-candidates-receipt';
import { EmailExtractionSettingsService } from '../settings/email-extraction-settings.service';

type Db = Prisma.TransactionClient;
type Job = Prisma.EmailExtractionJobGetPayload<{ include: { items: true } }>;
export interface ExtractionActionSourceFence {
  tx: Db;
  actor: AuthUser;
  snapshot: InboxSourceSnapshot;
  job: Job;
  review: EmailExtractionReview;
  original: ExtractionReviewOriginal;
  state: ExtractionReviewState;
}
const hash = (value: unknown) =>
  createHash('sha256').update(canonicalReviewJson(value)).digest('hex');
const same = (a: unknown, b: unknown) =>
  canonicalReviewJson(a) === canonicalReviewJson(b);
const withheld = () => ({
  status: 'withheld',
  reason: 'current_company_access_required',
});
const sourceOf = (original: ExtractionReviewOriginal) =>
  original.sourceReceipt ??
  ('capturedSource' in original ? original.capturedSource : null)!;
const savedSenderHash = (original: ExtractionReviewOriginal) =>
  original.sourceReceipt?.matching.sender.senderHash ??
  ('observedSenderHash' in original ? original.observedSenderHash : null);

/** Manual review owns no extractor, matcher or canonical-creation dependency. */
@Injectable()
export class InboxExtractionReviewService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sources: InboxExtractionSourceService,
    private readonly access: EmailConnectorAccessService,
    private readonly attachments: AttachmentsService,
    private readonly audit: AuditService,
    private readonly settings: EmailExtractionSettingsService,
  ) {}

  async fenceActionLookup(
    tx: Db,
    threadId: string,
    messageId: string,
    actor: AuthUser,
  ): Promise<void> {
    this.basePermissions(actor, false);
    const currentActor = await this.authority(tx, actor, false);
    await this.context(tx, threadId, messageId, currentActor);
  }

  /** Caller owns the transaction. Keep actions in the publication/review lock order. */
  async fenceActionSource(
    tx: Db,
    threadId: string,
    messageId: string,
    actor: AuthUser,
    reviewId: string,
    write: boolean,
  ): Promise<ExtractionActionSourceFence> {
    this.basePermissions(actor, write);
    const currentActor = await this.authority(tx, actor, write);
    const { snapshot, job } = await this.context(
      tx,
      threadId,
      messageId,
      currentActor,
    );
    if (write)
      await this.access.requireThreadCapability(
        currentActor,
        threadId,
        'manage',
        tx,
      );
    await tx.$queryRaw`SELECT id FROM email_extraction_reviews WHERE "tenantId"=${actor.tenantId} AND "jobId"=${job.id}::uuid AND id=${reviewId}::uuid FOR UPDATE`;
    const review = await tx.emailExtractionReview.findFirst({
      where: { tenantId: actor.tenantId, jobId: job.id, id: reviewId },
    });
    if (!review)
      throw new NotFoundException('Retained extraction review not found');
    return {
      tx,
      actor: currentActor,
      snapshot,
      job,
      review,
      ...this.decode(review, job),
    };
  }

  async assertActionSourceCurrent(
    fence: ExtractionActionSourceFence,
    expected: {
      expectedGeneration: number;
      expectedSourceHash: string;
      expectedOriginalHash: string;
      expectedReviewRevision: number;
    },
  ): Promise<void> {
    const { tx, actor, snapshot, job, review, original } = fence;
    if (
      job.status !== 'completed' ||
      job.generation !== expected.expectedGeneration ||
      review.generation !== job.generation ||
      review.revision !== expected.expectedReviewRevision ||
      review.originalSnapshotHash !== expected.expectedOriginalHash ||
      snapshot.sourceHash !== expected.expectedSourceHash ||
      review.sourceContentHash !== snapshot.sourceHash ||
      sourceOf(original).sourceHash !== snapshot.sourceHash ||
      ('provenance' in original && original.provenance === 'legacy'
        ? !this.sameSource(job, snapshot)
        : review.sourceSchemaVersion !== snapshot.sourceSchemaVersion ||
          job.sourceContentHash !== snapshot.sourceHash) ||
      !same(
        job.items.map((item) => item.id).sort(),
        original.items.map((item) => item.id).sort(),
      )
    )
      throw this.conflict('EMAIL_ACTION_SOURCE_CHANGED');
    await this.verifyBytes(tx, snapshot, original, actor);
  }

  async assertActionWriteAuthority(
    fence: ExtractionActionSourceFence,
  ): Promise<void> {
    this.basePermissions(fence.actor, true);
    await this.access.requireThreadCapability(
      fence.actor,
      fence.snapshot.threadId,
      'manage',
      fence.tx,
    );
  }

  async getReview(
    threadId: string,
    messageId: string,
    actor: AuthUser,
    rawQuery: unknown = {},
  ) {
    const query = parseReviewQuery(rawQuery);
    this.basePermissions(actor, false);
    return this.persist(async (tx) => {
      const currentActor = await this.authority(tx, actor, false);
      const { snapshot, job } = await this.context(
        tx,
        threadId,
        messageId,
        currentActor,
      );
      const generation = query.generation ?? job.generation;
      const review = await tx.emailExtractionReview.findFirst({
        where: { tenantId: actor.tenantId, jobId: job.id, generation },
      });
      if (!review && generation !== job.generation)
        throw new NotFoundException('Retained extraction generation not found');
      let original: ExtractionReviewOriginal;
      let state: ExtractionReviewState;
      if (review) ({ original, state } = this.decode(review, job));
      else {
        if (job.status !== 'completed')
          return {
            schemaVersion: 1,
            status: 'unavailable',
            currentGeneration: job.generation,
            eligibility: {
              canReview: false,
              reason: 'completed_original_required',
            },
            ...(await this.generationPage(tx, job, query)),
            operation: await this.operationReceipt(
              tx,
              currentActor,
              snapshot,
              job,
              query.operationId,
            ),
          };
        try {
          const baseline = this.legacy(job, snapshot);
          original = readExtractionReviewOriginal(
            baseline.originalSnapshotJson,
          );
          state = reviewStateSchema.parse(baseline.currentStateJson);
        } catch {
          return {
            schemaVersion: 1,
            status: 'legacy',
            currentGeneration: job.generation,
            eligibility: {
              canReview: false,
              reason: 'legacy_source_unidentifiable_refresh_required',
            },
            ...(await this.generationPage(tx, job, query)),
            operation: await this.operationReceipt(
              tx,
              currentActor,
              snapshot,
              job,
              query.operationId,
            ),
          };
        }
      }
      return this.project(
        tx,
        currentActor,
        snapshot,
        job,
        review,
        original,
        state,
        query,
      );
    });
  }

  async updateReview(
    threadId: string,
    messageId: string,
    actor: AuthUser,
    rawCommand: unknown,
  ) {
    const command = parseReviewCommand(rawCommand);
    this.basePermissions(actor, true);
    const requestHash = hash({ threadId, messageId, command });
    const result = await this.persist(async (tx) => {
      const currentActor = await this.authority(tx, actor, true);
      const { snapshot, job } = await this.context(
        tx,
        threadId,
        messageId,
        currentActor,
      );
      const operation = await tx.emailExtractionReviewRevision.findFirst({
        where: { tenantId: actor.tenantId, operationId: command.operationId },
      });
      if (operation) {
        const retained = await tx.emailExtractionReview.findFirst({
          where: {
            tenantId: actor.tenantId,
            id: operation.reviewId,
            jobId: job.id,
            generation: command.expectedGeneration,
          },
        });
        if (
          !retained ||
          operation.actorId !== actor.id ||
          operation.actorPrincipalType !==
            (currentActor.principalType ?? 'human') ||
          operation.requestHash !== requestHash
        )
          throw this.conflict('EMAIL_REVIEW_OPERATION_REUSED');
        const { original, state } = this.decode(retained, job);
        return {
          value: await this.project(
            tx,
            currentActor,
            snapshot,
            job,
            retained,
            original,
            state,
            { limit: 20, operationId: command.operationId },
          ),
          audit: null,
        };
      }
      if (
        job.status !== 'completed' ||
        job.generation !== command.expectedGeneration ||
        snapshot.sourceHash !== command.expectedSourceHash
      )
        throw this.conflict('EMAIL_REVIEW_SOURCE_CHANGED');
      let review = await tx.emailExtractionReview.findFirst({
        where: {
          tenantId: actor.tenantId,
          jobId: job.id,
          generation: job.generation,
        },
      });
      if (!review) {
        let baseline: ReturnType<typeof buildLegacyExtractionReviewBaseline>;
        try {
          baseline = this.legacy(job, snapshot);
        } catch {
          throw this.conflict(
            'EMAIL_REVIEW_LEGACY_INELIGIBLE',
            'Legacy source identity is unavailable; deliberate extraction refresh is required',
          );
        }
        // A rejected first command rolls this insert back with the entire transaction.
        review = await tx.emailExtractionReview.create({
          data: {
            tenantId: actor.tenantId,
            jobId: job.id,
            generation: job.generation,
            sourceSchemaVersion: job.sourceSchemaVersion,
            sourceContentHash: snapshot.sourceHash,
            completedAt: job.completedAt,
            ...baseline,
          },
        });
      }
      await tx.$queryRaw`SELECT id FROM email_extraction_reviews WHERE "tenantId"=${actor.tenantId} AND id=${review.id}::uuid AND "jobId"=${job.id}::uuid FOR UPDATE`;
      const { original, state } = this.decode(review, job);
      if (
        review.sourceContentHash !== snapshot.sourceHash ||
        sourceOf(original).sourceHash !== snapshot.sourceHash ||
        ('provenance' in original && original.provenance === 'legacy'
          ? !this.sameSource(job, snapshot)
          : review.sourceSchemaVersion !== snapshot.sourceSchemaVersion ||
            job.sourceContentHash !== snapshot.sourceHash)
      )
        throw this.conflict('EMAIL_REVIEW_SOURCE_CHANGED');
      if (review.revision !== command.expectedRevision)
        throw this.conflict('EMAIL_REVIEW_REVISION_CHANGED');
      const currentIds = job.items.map((item) => item.id).sort();
      if (!same(currentIds, original.items.map((item) => item.id).sort()))
        throw this.conflict('EMAIL_REVIEW_SOURCE_CHANGED');
      await this.verifyBytes(tx, snapshot, original, currentActor);
      const changed = await this.apply(
        tx,
        review,
        original,
        state,
        command,
        currentActor,
        snapshot,
      );
      const claimed = await tx.emailExtractionReview.updateMany({
        where: {
          tenantId: actor.tenantId,
          id: review.id,
          revision: command.expectedRevision,
        },
        data: {
          revision: { increment: 1 },
          currentStateJson: state as unknown as Prisma.InputJsonObject,
        },
      });
      if (claimed.count !== 1)
        throw this.conflict('EMAIL_REVIEW_REVISION_CHANGED');
      const [clock] = await tx.$queryRaw<
        Array<{ now: Date }>
      >`SELECT clock_timestamp() AS now`;
      if (!clock) throw new Error('Review database clock unavailable');
      await tx.emailExtractionReviewRevision.create({
        data: {
          tenantId: actor.tenantId,
          reviewId: review.id,
          revision: review.revision + 1,
          operationId: command.operationId,
          requestHash,
          actorId: actor.id,
          actorPrincipalType: currentActor.principalType ?? 'human',
          createdAt: clock.now,
          targetType: changed.targetType,
          targetItemId: changed.targetItemId,
          targetProposalId: changed.targetProposalId,
          beforeJson: changed.before as Prisma.InputJsonObject,
          afterJson: changed.after as Prisma.InputJsonObject,
          changedCategoriesJson: changed.categories,
        },
      });
      const audit = await this.audit.recordEventDurably(
        {
          actorUserId: currentActor.id,
          actorLogin: currentActor.login,
          action: 'inbox.extraction.review',
          entityType: 'email_extraction_review',
          entityId: review.id,
          detail: {
            generation: review.generation,
            revision: review.revision + 1,
            operationId: command.operationId,
            categories: changed.categories,
          },
        },
        randomUUID(),
        tx,
      );
      review = {
        ...review,
        revision: review.revision + 1,
        currentStateJson: state as unknown as Prisma.JsonObject,
      };
      const value = await this.project(
        tx,
        currentActor,
        snapshot,
        job,
        review,
        original,
        state,
        { limit: 20, operationId: command.operationId },
      );
      // Storage bytes are not PostgreSQL rows. Check again after the durable
      // writes and projection; a late byte failure rolls every write back.
      await this.verifyBytes(tx, snapshot, original, currentActor);
      return { value, audit };
    }, command.operationId);
    if (result.audit) this.audit.rememberEvent(result.audit);
    return result.value;
  }

  private basePermissions(actor: AuthUser, write: boolean) {
    if (actor.portalCompanyId || actor.portalRole)
      throw new ForbiddenException('Portal review is unavailable');
    for (const permission of [
      'inbox.read',
      'products.read',
      ...(write ? ['inbox.write'] : []),
    ] as PermissionCode[])
      if (!actor.permissions.includes(permission))
        throw new ForbiddenException({
          code: 'MISSING_PERMISSION',
          missingPermissions: [permission],
        });
  }

  private async authority(
    tx: Db,
    actor: AuthUser,
    write: boolean,
  ): Promise<AuthUser> {
    const rows = await tx.$queryRaw<
      Array<{
        rolesJson: unknown;
        isActive: boolean;
        principalType: string;
        login: string;
        portalCompanyId: string | null;
        portalRole: string | null;
      }>
    >`SELECT "rolesJson", "isActive", "principalType", login, "portalCompanyId", "portalRole" FROM auth_users WHERE "tenantId"=${actor.tenantId} AND id=${actor.id}::uuid FOR SHARE`;
    const user = rows[0];
    if (
      !user?.isActive ||
      user.portalCompanyId ||
      user.portalRole ||
      !['human', 'ai'].includes(user.principalType)
    )
      throw new ForbiddenException('Current review authority is unavailable');
    const roles = Array.isArray(user.rolesJson)
      ? user.rolesJson.filter(
          (role): role is string => typeof role === 'string',
        )
      : [];
    const rowsRoles = roles.length
      ? await tx.$queryRaw<Array<{ code: string; permissionsJson: unknown }>>(
          Prisma.sql`SELECT code, "permissionsJson" FROM auth_roles WHERE "tenantId"=${actor.tenantId} AND code IN (${Prisma.join(roles)}) ORDER BY code FOR SHARE`,
        )
      : [];
    const permissions = new Set(
      rowsRoles.flatMap((row) =>
        Array.isArray(row.permissionsJson)
          ? row.permissionsJson.filter(
              (p): p is string => typeof p === 'string',
            )
          : [],
      ),
    );
    const current = {
      ...actor,
      login: user.login,
      principalType: user.principalType as 'human' | 'ai',
      roles,
      permissions: actor.permissions.filter((permission) =>
        permissions.has(permission),
      ),
    };
    this.basePermissions(current, write);
    return current;
  }

  private async context(
    tx: Db,
    threadId: string,
    messageId: string,
    actor: AuthUser,
  ) {
    if (
      !postgresUuidSchema.safeParse(threadId).success ||
      !postgresUuidSchema.safeParse(messageId).success
    )
      throw new NotFoundException('Incoming email message not found');
    // Same parent-first sequence as extraction publication. Thread UPDATE pins
    // message/manifest insertions; every raw child query has tenant ancestry.
    await this.access.requireThreadCapability(actor, threadId, 'read', tx);
    const messages = await tx.$queryRaw<
      Array<{ id: string }>
    >`SELECT m.id FROM sales_intake_messages m JOIN sales_intake_threads t ON t.id=m."threadId" WHERE t."tenantId"=${actor.tenantId} AND t.id=${threadId}::uuid AND m.id=${messageId}::uuid AND m.direction='incoming' AND t."sourceType"='email' FOR UPDATE OF m`;
    if (messages.length !== 1)
      throw new NotFoundException('Incoming email message not found');
    await tx.$queryRaw`SELECT id FROM sales_intake_email_attachments WHERE "tenantId"=${actor.tenantId} AND "threadId"=${threadId}::uuid AND "messageId"=${messageId}::uuid ORDER BY id FOR SHARE`;
    const snapshot = await this.sources.captureSnapshot(
      threadId,
      messageId,
      actor,
      tx,
    );
    await this.attachments.fenceInboundIntakeSources(
      snapshot.manifests
        .filter((m) => m.status === 'stored' && m.attachmentId)
        .map((m) => m.attachmentId!),
      actor,
      tx,
    );
    const jobs = await tx.$queryRaw<
      Array<{ id: string }>
    >`SELECT id FROM email_extraction_jobs WHERE "tenantId"=${actor.tenantId} AND "threadId"=${threadId}::uuid AND "messageId"=${messageId}::uuid FOR UPDATE`;
    if (jobs.length !== 1)
      throw new NotFoundException('Extraction result not found');
    const job = await tx.emailExtractionJob.findFirst({
      where: { tenantId: actor.tenantId, id: jobs[0]!.id, threadId, messageId },
      include: { items: { orderBy: { ordinal: 'asc' } } },
    });
    if (!job) throw new NotFoundException('Extraction result not found');
    return { snapshot, job };
  }

  private decode(review: EmailExtractionReview, job: Job) {
    const original = readExtractionReviewOriginal(review.originalSnapshotJson);
    const state = reviewStateSchema.parse(review.currentStateJson);
    if (
      hash(original) !== review.originalSnapshotHash ||
      original.jobId !== job.id ||
      original.tenantId !== job.tenantId ||
      original.threadId !== job.threadId ||
      original.messageId !== job.messageId ||
      original.generation !== review.generation ||
      original.sourceHash !== review.sourceContentHash ||
      !same(
        original.items.map((i) => i.id).sort(),
        state.items.map((i) => i.itemId).sort(),
      )
    )
      throw new Error('Invalid durable extraction review identity');
    return { original, state };
  }

  private sameSource(job: Job, snapshot: InboxSourceSnapshot) {
    return (
      job.sourceContentHash ===
      (job.sourceSchemaVersion === INBOX_SOURCE_SCHEMA_VERSION
        ? snapshot.sourceHash
        : snapshot.bodyHash)
    );
  }

  private legacy(job: Job, snapshot: InboxSourceSnapshot) {
    if (!this.sameSource(job, snapshot) || job.status !== 'completed')
      throw new Error('Legacy body identity unavailable');
    const captured = this.sources.toSnapshotJson(
      snapshot,
      {
        sourceHash: snapshot.sourceHash,
        sourceSchemaVersion: snapshot.sourceSchemaVersion,
        sourceCoverage: {
          status: 'unknown',
          declaredAttachmentCount: snapshot.declaredAttachmentCount,
          representedAttachmentCount: snapshot.manifests.length,
          unrepresentedAttachmentCount: snapshot.unrepresentedAttachmentCount,
          sources: [],
        },
        windows: [],
        inputCharCount: 0,
        inputTruncated: false,
        outcome: 'incomplete',
      },
      job.generation,
    );
    return buildLegacyExtractionReviewBaseline(
      job,
      captured,
      senderMetadataHash(snapshot.message.senderText),
    );
  }

  private async verifyBytes(
    tx: Db,
    snapshot: InboxSourceSnapshot,
    original: ExtractionReviewOriginal,
    actor: AuthUser,
  ) {
    const receipt = sourceOf(original);
    if (
      receipt.bodyHash !== snapshot.bodyHash ||
      receipt.sourceHash !== snapshot.sourceHash ||
      receipt.manifests.length !== snapshot.manifests.length
    )
      throw this.conflict('EMAIL_REVIEW_SOURCE_CHANGED');
    for (const manifest of receipt.manifests) {
      if (manifest.status !== 'stored') continue;
      if (
        !manifest.attachmentId ||
        manifest.actualSize === null ||
        !manifest.contentHash
      )
        throw this.conflict('EMAIL_REVIEW_SOURCE_CHANGED');
      try {
        const verified = await this.attachments.readVerifiedInboundIntakeSource(
          manifest.attachmentId,
          actor,
          {
            fileName: manifest.fileName,
            mimeType: manifest.mimeType,
            fileSize: manifest.actualSize,
            contentHash: manifest.contentHash,
          },
          tx,
        );
        if (
          verified.provenance.threadId !== snapshot.threadId ||
          verified.provenance.messageId !== snapshot.messageId ||
          verified.provenance.manifestId !== manifest.id ||
          verified.binary.tenantId !== actor.tenantId ||
          verified.binary.entityId !== snapshot.messageId ||
          verified.binary.entityType !== 'sales_intake_message' ||
          verified.binary.buffer.length !== manifest.actualSize ||
          createHash('sha256').update(verified.binary.buffer).digest('hex') !==
            manifest.contentHash
        )
          throw this.conflict('EMAIL_REVIEW_SOURCE_CHANGED');
      } catch (error) {
        if (
          error instanceof ForbiddenException ||
          error instanceof NotFoundException
        )
          throw error;
        if (error instanceof ConflictException)
          throw this.conflict('EMAIL_REVIEW_SOURCE_CHANGED');
        throw error;
      }
    }
    const recaptured = await this.sources.captureSnapshot(
      snapshot.threadId,
      snapshot.messageId,
      actor,
      tx,
    );
    if (recaptured.sourceHash !== snapshot.sourceHash)
      throw this.conflict('EMAIL_REVIEW_SOURCE_CHANGED');
  }

  private async apply(
    tx: Db,
    review: EmailExtractionReview,
    original: ExtractionReviewOriginal,
    state: ExtractionReviewState,
    command: ExtractionReviewCommand,
    actor: AuthUser,
    snapshot: InboxSourceSnapshot,
  ) {
    let before: unknown;
    let after: unknown;
    let targetType: 'item' | 'counterparty' | 'proposal';
    let targetItemId: string | null = null;
    let targetProposalId: string | null = null;
    const categories: ExtractionReviewChangedCategory[] = [];
    if (command.command === 'item') {
      const item = state.items.find((i) => i.itemId === command.itemId);
      const extracted = original.items.find((i) => i.id === command.itemId);
      if (!item || !extracted)
        throw new NotFoundException('Review item not found');
      if (item.revision !== command.expectedItemRevision)
        throw this.conflict('EMAIL_REVIEW_REVISION_CHANGED');
      before = structuredClone(item);
      targetType = 'item';
      targetItemId = item.itemId;
      if (command.action === 'accept') {
        item.facts = reviewFactsSchema.parse({
          ...item.facts,
          ...command.facts,
        });
        await this.validateProduct(
          tx,
          command.productChoice,
          actor,
          review.id,
          item.itemId,
          extracted,
        );
        item.productChoice = command.productChoice;
        const originalFacts = this.originalFacts(extracted);
        const correctedFacts = !this.factsEqual(item.facts, originalFacts);
        const override =
          extracted.matchStatus === 'matched' &&
          extracted.matchedProductId !== null &&
          (item.productChoice.kind !== 'catalog' ||
            item.productChoice.productId !== extracted.matchedProductId);
        if (override && !command.reason)
          throw this.conflict(
            'EMAIL_REVIEW_REASON_REQUIRED',
            'Overriding a unique suggestion requires a reason',
          );
        item.disposition =
          correctedFacts || override ? 'corrected' : 'confirmed';
        if (correctedFacts) categories.push('fact_fields');
        if (override) categories.push('product_override');
      } else
        item.disposition =
          command.action === 'reject' ? 'rejected' : 'unreviewed';
      item.reason = command.reason ?? null;
      item.revision++;
      categories.push('disposition');
      after = item;
    } else if (command.command === 'counterparty') {
      this.companyPermission(actor);
      this.senderFence(original, snapshot, command.expectedSenderHash);
      // The existing choice is part of current authority, including its contact
      // and saved evidence. Pin it before any replacement can hide lost access.
      await this.validateCompany(
        tx,
        state.counterparty.choice,
        actor,
        original,
        review.id,
        snapshot,
      );
      if (state.counterparty.revision !== command.expectedCounterpartyRevision)
        throw this.conflict('EMAIL_REVIEW_REVISION_CHANGED');
      await this.validateCompany(
        tx,
        command.choice,
        actor,
        original,
        review.id,
        snapshot,
      );
      this.requireSenderOverrideReason(
        original,
        command.choice,
        command.reason,
      );
      before = structuredClone(state.counterparty);
      state.counterparty = {
        revision: state.counterparty.revision + 1,
        choice: command.choice,
        reason: command.reason ?? null,
      };
      after = state.counterparty;
      targetType = 'counterparty';
      categories.push('counterparty');
    } else {
      targetType = 'proposal';
      let proposal: EmailExtractionEntityProposal | null =
        command.action === 'create'
          ? null
          : await tx.emailExtractionEntityProposal.findFirst({
              where: {
                tenantId: actor.tenantId,
                reviewId: review.id,
                id: command.proposalId,
              },
            });
      if (command.action !== 'create' && !proposal)
        throw new NotFoundException('Review proposal not found');
      const kind =
        command.action === 'create' ? command.payload.kind : proposal!.kind;
      const itemId =
        command.action === 'create' ? command.itemId : proposal!.originalItemId;
      const target =
        kind === 'product'
          ? state.items.find((i) => i.itemId === itemId)
          : state.counterparty;
      if (!target)
        throw new NotFoundException('Review proposal anchor not found');
      if (kind === 'company') {
        this.companyPermission(actor);
        this.senderFence(original, snapshot, command.expectedSenderHash);
        await this.validateCompany(
          tx,
          state.counterparty.choice,
          actor,
          original,
          review.id,
          snapshot,
        );
      }
      if (
        target.revision !== command.expectedTargetRevision ||
        (proposal &&
          command.action !== 'create' &&
          proposal.revision !== command.expectedProposalRevision)
      )
        throw this.conflict('EMAIL_REVIEW_REVISION_CHANGED');
      if (proposal?.status === 'withdrawn')
        throw this.conflict('EMAIL_REVIEW_REVISION_CHANGED');
      if (command.action !== 'withdraw' && command.payload.kind !== kind)
        throw this.conflict('EMAIL_REVIEW_REVISION_CHANGED');
      const currentChoice =
        'productChoice' in target ? target.productChoice : target.choice;
      const selected =
        proposal !== null &&
        currentChoice.kind === 'proposal' &&
        currentChoice.proposalId === proposal.id;
      const affectsSelection = command.action === 'create' || selected;
      const changesSelection =
        command.action === 'create' ||
        (command.action === 'withdraw' && selected);
      const proposalId = proposal?.id ?? randomUUID();
      const choice =
        command.action === 'withdraw'
          ? { kind: 'unresolved' as const }
          : { kind: 'proposal' as const, proposalId };
      const extracted =
        'productChoice' in target
          ? original.items.find((i) => i.id === target.itemId)!
          : null;
      const uniqueProductOverride =
        extracted?.matchStatus === 'matched' &&
        extracted.matchedProductId !== null;
      if (changesSelection && uniqueProductOverride && !command.reason)
        throw this.conflict('EMAIL_REVIEW_REASON_REQUIRED');
      if (changesSelection && kind === 'company')
        this.requireSenderOverrideReason(original, choice, command.reason);
      before = proposal
        ? this.proposalValue(proposal, selected ? target.reason : null)
        : { status: 'absent' };
      if (command.action === 'create') {
        const active = await tx.emailExtractionEntityProposal.findFirst({
          where: {
            tenantId: actor.tenantId,
            reviewId: review.id,
            kind,
            originalItemId: itemId,
            status: 'proposed',
          },
        });
        if (active) throw this.conflict('EMAIL_REVIEW_REVISION_CHANGED');
        proposal = await tx.emailExtractionEntityProposal.create({
          data: {
            id: proposalId,
            tenantId: actor.tenantId,
            reviewId: review.id,
            kind,
            originalItemId: itemId,
            payloadJson: command.payload as unknown as Prisma.InputJsonObject,
          },
        });
      } else
        proposal = await tx.emailExtractionEntityProposal.update({
          where: {
            tenantId_id: { tenantId: actor.tenantId, id: proposal!.id },
          },
          data: {
            revision: { increment: 1 },
            ...(command.action === 'edit'
              ? {
                  payloadJson:
                    command.payload as unknown as Prisma.InputJsonObject,
                }
              : { status: 'withdrawn' }),
          },
        });
      targetProposalId = proposal.id;
      target.revision++;
      if (affectsSelection && 'productChoice' in target) {
        target.productChoice = choice;
        if (
          changesSelection &&
          ['confirmed', 'corrected'].includes(target.disposition)
        ) {
          const facts = this.originalFacts(extracted!);
          target.disposition =
            !this.factsEqual(target.facts, facts) || uniqueProductOverride
              ? 'corrected'
              : 'confirmed';
        }
        if (changesSelection && uniqueProductOverride)
          categories.push('product_override');
      } else if (affectsSelection && 'choice' in target) target.choice = choice;
      if (
        affectsSelection &&
        (command.action === 'create' || command.reason !== undefined)
      )
        target.reason = command.reason ?? null;
      after = this.proposalValue(
        proposal,
        command.reason ?? (selected ? target.reason : null),
      );
      categories.push(
        kind === 'product' ? 'product_proposal' : 'company_proposal',
      );
    }
    return {
      before,
      after,
      categories,
      targetType,
      targetItemId,
      targetProposalId,
    };
  }

  private originalFacts(item: ExtractionReviewOriginal['items'][number]) {
    return reviewFactsSchema.parse(
      Object.fromEntries(
        Object.keys(reviewFactsSchema.shape).map((key) => [
          key,
          item[key as keyof typeof item],
        ]),
      ),
    );
  }

  private factsEqual(a: unknown, b: unknown) {
    const normalize = (value: unknown) => {
      const facts = reviewFactsSchema.parse(value);
      return {
        ...facts,
        quantity:
          facts.quantity === null
            ? null
            : new Prisma.Decimal(facts.quantity).toString(),
        unitPrice:
          facts.unitPrice === null
            ? null
            : new Prisma.Decimal(facts.unitPrice).toString(),
      };
    };
    return same(normalize(a), normalize(b));
  }
  private companyPermission(actor: AuthUser) {
    if (!actor.permissions.includes('companies.read'))
      throw new ForbiddenException({
        code: 'MISSING_PERMISSION',
        missingPermissions: ['companies.read'],
      });
  }
  private requireSenderOverrideReason(
    original: ExtractionReviewOriginal,
    choice: ExtractionReviewState['counterparty']['choice'],
    reason: string | undefined,
  ) {
    const saved = original.sourceReceipt?.matching.sender;
    const candidate =
      saved?.status === 'matched' &&
      'candidates' in saved &&
      saved.candidates.length === 1
        ? saved.candidates[0]
        : undefined;
    if (
      candidate &&
      (choice.kind !== 'company' ||
        choice.companyId !== candidate.companyId ||
        choice.contactId !== candidate.contactId) &&
      !reason
    )
      throw this.conflict('EMAIL_REVIEW_REASON_REQUIRED');
  }
  private senderFence(
    original: ExtractionReviewOriginal,
    snapshot: InboxSourceSnapshot,
    expected: string | undefined,
  ) {
    const savedHash = savedSenderHash(original);
    if (
      !expected ||
      expected !== senderMetadataHash(snapshot.message.senderText) ||
      (savedHash && savedHash !== expected)
    )
      throw this.conflict('EMAIL_REVIEW_SOURCE_CHANGED');
  }
  private async validateProduct(
    tx: Db,
    choice: ExtractionReviewState['items'][number]['productChoice'],
    actor: AuthUser,
    reviewId: string,
    itemId: string,
    original: ExtractionReviewOriginal['items'][number],
  ) {
    if (choice.kind === 'catalog') {
      await tx.$queryRaw`SELECT id FROM catalog_products WHERE "tenantId"=${actor.tenantId} AND id=${choice.productId}::uuid FOR SHARE`;
      const product = await tx.catalogProduct.findFirst({
        where: {
          tenantId: actor.tenantId,
          id: choice.productId,
          isActive: true,
        },
        select: { id: true },
      });
      if (
        !product ||
        (choice.selection === 'suggestion' &&
          !original.matchingReceipt?.candidates.some(
            (c) => c.id === product.id,
          ))
      )
        throw new NotFoundException('Current catalog selection not found');
    } else if (
      choice.kind === 'proposal' &&
      !(await tx.emailExtractionEntityProposal.findFirst({
        where: {
          tenantId: actor.tenantId,
          reviewId,
          id: choice.proposalId,
          originalItemId: itemId,
          kind: 'product',
          status: 'proposed',
        },
      }))
    )
      throw new NotFoundException('Current review proposal not found');
  }

  private async pinCompany(tx: Db, companyId: string, actor: AuthUser) {
    await tx.$queryRaw`SELECT id FROM crm_companies WHERE "tenantId"=${actor.tenantId} AND id=${companyId}::uuid FOR UPDATE`;
    // Parent share lock fences contact/channel FK inserts. Pin the existing
    // evidence rows too, then run the shared saved-evidence projector.
    await tx.$queryRaw`SELECT c.id FROM crm_contacts c JOIN crm_companies p ON p.id=c."companyId" WHERE p."tenantId"=${actor.tenantId} AND p.id=${companyId}::uuid ORDER BY c.id FOR SHARE OF c`;
    await tx.$queryRaw`SELECT id FROM crm_company_channels WHERE "tenantId"=${actor.tenantId} AND "companyId"=${companyId}::uuid ORDER BY id FOR SHARE`;
    return tx.crmCompany.findFirst({
      where: {
        tenantId: actor.tenantId,
        id: companyId,
        isActive: true,
        ...companyVisibilityWhere(actor),
      },
      select: { id: true, displayName: true },
    });
  }
  private async validateCompany(
    tx: Db,
    choice: ExtractionReviewState['counterparty']['choice'],
    actor: AuthUser,
    original: ExtractionReviewOriginal,
    reviewId: string,
    snapshot: InboxSourceSnapshot,
  ) {
    if (choice.kind === 'company') {
      if (!(await this.pinCompany(tx, choice.companyId, actor)))
        throw new NotFoundException('Current company selection not found');
      if (
        choice.contactId &&
        !(await tx.crmContact.findFirst({
          where: {
            id: choice.contactId,
            companyId: choice.companyId,
            isActive: true,
            company: {
              tenantId: actor.tenantId,
              isActive: true,
              ...companyVisibilityWhere(actor),
            },
          },
          select: { id: true },
        }))
      )
        throw new NotFoundException('Current contact selection not found');
      if (choice.selection === 'suggestion') {
        const projected = await projectSenderReceipt(
          original.sourceReceipt?.matching.sender,
          snapshot.message.senderText,
          actor,
          tx,
        );
        if (
          !('candidates' in projected) ||
          !projected.candidates?.some(
            (c) =>
              c.companyId === choice.companyId &&
              c.contactId === choice.contactId,
          )
        )
          throw new NotFoundException(
            'Current saved sender evidence not found',
          );
      }
    } else if (
      choice.kind === 'proposal' &&
      !(await tx.emailExtractionEntityProposal.findFirst({
        where: {
          tenantId: actor.tenantId,
          reviewId,
          id: choice.proposalId,
          kind: 'company',
          status: 'proposed',
        },
      }))
    )
      throw new NotFoundException('Current company proposal not found');
  }

  private proposalValue(
    proposal: EmailExtractionEntityProposal,
    reason?: string | null,
  ) {
    return {
      id: proposal.id,
      kind: proposal.kind,
      itemId: proposal.originalItemId,
      revision: proposal.revision,
      status: proposal.status,
      payload: entityProposalPayloadSchema.parse(proposal.payloadJson),
      ...(reason !== undefined ? { reason } : {}),
    };
  }
  private async projectProduct(
    tx: Db,
    choice: ExtractionReviewState['items'][number]['productChoice'],
    actor: AuthUser,
    proposals: EmailExtractionEntityProposal[],
  ) {
    if (choice.kind === 'catalog') {
      const product = await tx.catalogProduct.findFirst({
        where: {
          tenantId: actor.tenantId,
          id: choice.productId,
          isActive: true,
        },
        select: { id: true, defaultName: true, internalCode: true },
      });
      return product
        ? { ...choice, product }
        : { kind: 'unavailable', reason: 'current_catalog_changed' };
    }
    if (
      choice.kind === 'proposal' &&
      !proposals.some(
        (p) =>
          p.id === choice.proposalId &&
          p.kind === 'product' &&
          p.status === 'proposed',
      )
    )
      return { kind: 'unavailable', reason: 'proposal_withdrawn' };
    return choice;
  }
  private async projectCompany(
    tx: Db,
    value: ExtractionReviewState['counterparty'],
    actor: AuthUser,
    original: ExtractionReviewOriginal,
    snapshot: InboxSourceSnapshot,
    proposals: EmailExtractionEntityProposal[],
  ) {
    if (
      !actor.permissions.includes('companies.read') ||
      savedSenderHash(original) !==
        senderMetadataHash(snapshot.message.senderText)
    )
      return withheld();
    const choice = value.choice;
    if (choice.kind === 'company') {
      const company = await tx.crmCompany.findFirst({
        where: {
          tenantId: actor.tenantId,
          id: choice.companyId,
          isActive: true,
          ...companyVisibilityWhere(actor),
        },
        select: { id: true, displayName: true },
      });
      const contact =
        choice.contactId && company
          ? await tx.crmContact.findFirst({
              where: {
                id: choice.contactId,
                companyId: company.id,
                isActive: true,
              },
              select: { id: true, fullName: true },
            })
          : null;
      if (!company || (choice.contactId && !contact)) return withheld();
      if (choice.selection === 'suggestion') {
        const receipt = await projectSenderReceipt(
          original.sourceReceipt?.matching.sender,
          snapshot.message.senderText,
          actor,
          tx,
        );
        if (
          !('candidates' in receipt) ||
          !receipt.candidates?.some(
            (c) =>
              c.companyId === choice.companyId &&
              c.contactId === choice.contactId,
          )
        )
          return withheld();
      }
      return { ...value, choice: { ...choice, company, contact } };
    }
    if (
      choice.kind === 'proposal' &&
      (!proposals.some(
        (p) => p.id === choice.proposalId && p.kind === 'company',
      ) ||
        (original.sourceReceipt?.matching.sender.senderHash &&
          original.sourceReceipt.matching.sender.senderHash !==
            senderMetadataHash(snapshot.message.senderText)))
    )
      return withheld();
    return value;
  }

  private async generationPage(tx: Db, job: Job, query: ExtractionReviewQuery) {
    const generations = await tx.emailExtractionReview.findMany({
      where: {
        tenantId: job.tenantId,
        jobId: job.id,
        ...(query.beforeGeneration !== undefined
          ? { generation: { lt: query.beforeGeneration } }
          : {}),
      },
      select: {
        generation: true,
        revision: true,
        completedAt: true,
        sourceSchemaVersion: true,
      },
      orderBy: { generation: 'desc' },
      take: query.limit + 1,
    });
    return {
      generations: generations
        .slice(0, query.limit)
        .map(({ generation, revision, completedAt, sourceSchemaVersion }) => ({
          generation,
          revision,
          completedAt: completedAt?.toISOString() ?? null,
          sourceSchemaVersion,
          historical: generation !== job.generation,
        })),
      nextGenerationCursor:
        generations.length > query.limit
          ? (generations[query.limit - 1]?.generation ?? null)
          : null,
    };
  }

  private async operationReceipt(
    tx: Db,
    actor: AuthUser,
    snapshot: InboxSourceSnapshot,
    job: Job,
    operationId: string | undefined,
    review: EmailExtractionReview | null = null,
    proposals?: EmailExtractionEntityProposal[],
  ) {
    if (!operationId) return null;
    const row = await tx.emailExtractionReviewRevision.findFirst({
      where: {
        tenantId: actor.tenantId,
        operationId,
        review: { jobId: job.id, tenantId: actor.tenantId },
      },
    });
    if (!row) return { operationId, status: 'not_observed' };
    const operationReview =
      row.reviewId === review?.id
        ? review
        : await tx.emailExtractionReview.findFirst({
            where: {
              tenantId: actor.tenantId,
              id: row.reviewId,
              jobId: job.id,
            },
          });
    if (!operationReview) throw new Error('Operation review unavailable');
    const decoded = this.decode(operationReview, job);
    const opProposals =
      row.reviewId === review?.id && proposals
        ? proposals
        : await tx.emailExtractionEntityProposal.findMany({
            where: {
              tenantId: actor.tenantId,
              reviewId: row.reviewId,
              status: 'proposed',
            },
            take: 41,
          });
    return {
      operationId,
      status: 'committed',
      generation: operationReview.generation,
      historical: operationReview.generation !== job.generation,
      receipt: await this.projectRevision(
        tx,
        row,
        actor,
        decoded.original,
        snapshot,
        opProposals,
      ),
    };
  }

  private async project(
    tx: Db,
    actor: AuthUser,
    snapshot: InboxSourceSnapshot,
    job: Job,
    review: EmailExtractionReview | null,
    original: ExtractionReviewOriginal,
    state: ExtractionReviewState,
    query: ExtractionReviewQuery,
  ) {
    const proposals = review
      ? await tx.emailExtractionEntityProposal.findMany({
          where: {
            tenantId: actor.tenantId,
            reviewId: review.id,
            status: 'proposed',
          },
          orderBy: { id: 'asc' },
          take: 41,
        })
      : [];
    const counterparty = await this.projectCompany(
      tx,
      state.counterparty,
      actor,
      original,
      snapshot,
      proposals,
    );
    const companyAllowed =
      actor.permissions.includes('companies.read') &&
      !('status' in counterparty && counterparty.status === 'withheld');
    const projectedProposals = proposals
      .filter((p) => p.kind === 'product' || companyAllowed)
      .map((p) => this.proposalValue(p));
    const items = await Promise.all(
      state.items.map(async (item) => ({
        ...item,
        productChoice: await this.projectProduct(
          tx,
          item.productChoice,
          actor,
          proposals,
        ),
      })),
    );
    const originalItems = await Promise.all(
      original.items.map(
        async ({ matchingReceipt, matchedProductId, ...facts }) => {
          const candidates = await Promise.all(
            (matchingReceipt?.candidates ?? []).map(async (saved) => {
              const current = await tx.catalogProduct.findFirst({
                where: {
                  tenantId: actor.tenantId,
                  id: saved.id,
                  isActive: true,
                },
                select: { id: true, defaultName: true, internalCode: true },
              });
              return current
                ? {
                    id: current.id,
                    defaultName: current.defaultName,
                    internalCode: current.internalCode,
                    score: saved.score,
                    matchedBy: saved.matchedBy,
                    matchKind: saved.matchKind,
                    matchConfidence: saved.matchConfidence,
                  }
                : null;
            }),
          );
          const product = matchedProductId
            ? await tx.catalogProduct.findFirst({
                where: {
                  tenantId: actor.tenantId,
                  id: matchedProductId,
                  isActive: true,
                },
                select: { id: true, defaultName: true },
              })
            : null;
          return {
            ...facts,
            matchedProduct: product,
            candidates: candidates.filter((c) => c !== null),
            matching: matchingReceipt?.matching ?? null,
          };
        },
      ),
    );
    const historyWhere: Prisma.EmailExtractionReviewRevisionWhereInput = {
      tenantId: actor.tenantId,
      reviewId: review?.id ?? '00000000-0000-0000-0000-000000000000',
      ...(query.beforeRevision !== undefined
        ? { revision: { lt: query.beforeRevision } }
        : {}),
    };
    const historyRows = review
      ? await tx.emailExtractionReviewRevision.findMany({
          where: historyWhere,
          orderBy: { revision: 'desc' },
          take: query.limit + 1,
        })
      : [];
    const history = await Promise.all(
      historyRows
        .slice(0, query.limit)
        .map((row) =>
          this.projectRevision(tx, row, actor, original, snapshot, proposals),
        ),
    );
    const generations = await this.generationPage(tx, job, query);
    const operation = await this.operationReceipt(
      tx,
      actor,
      snapshot,
      job,
      query.operationId,
      review,
      proposals,
    );
    let policy = null;
    try {
      policy = await this.settings.getPolicy(actor);
    } catch (error) {
      if (!(error instanceof ServiceUnavailableException)) throw error;
    }
    const sourceFresh = review
      ? review.sourceContentHash === snapshot.sourceHash
      : this.sameSource(job, snapshot);
    const current =
      job.status === 'completed' && original.generation === job.generation;
    const total = state.items.length;
    const count = (disposition: string) =>
      state.items.filter((i) => i.disposition === disposition).length;
    const confirmed = count('confirmed'),
      corrected = count('corrected'),
      rejected = count('rejected'),
      unreviewed = count('unreviewed');
    const reviewed = confirmed + corrected + rejected;
    const accepted = confirmed + corrected;
    const acceptedItems = state.items.filter((i) =>
      ['confirmed', 'corrected'].includes(i.disposition),
    );
    const factFieldCorrections = acceptedItems.filter((i) => {
      const o = original.items.find((item) => item.id === i.itemId)!;
      return !this.factsEqual(i.facts, this.originalFacts(o));
    }).length;
    const productOverrides = acceptedItems.filter((i) => {
      const o = original.items.find((item) => item.id === i.itemId)!;
      return (
        o.matchStatus === 'matched' &&
        o.matchedProductId !== null &&
        (i.productChoice.kind !== 'catalog' ||
          i.productChoice.productId !== o.matchedProductId)
      );
    }).length;
    const rate = (n: number, denominator = reviewed) =>
      denominator ? n / denominator : null;
    return {
      schemaVersion: 1,
      status: review ? 'saved' : 'legacy',
      reviewId: review?.id ?? null,
      jobId: job.id,
      generation: original.generation,
      revision: review?.revision ?? 0,
      counterpartyRevision: state.counterparty.revision,
      currentGeneration: job.generation,
      sourceHash: snapshot.sourceHash,
      originalSourceHash: original.sourceHash,
      originalSnapshotHash: review?.originalSnapshotHash ?? null,
      sourceSchemaVersion: original.sourceSchemaVersion,
      historical: !current,
      eligibility: {
        canReview:
          current && sourceFresh && actor.permissions.includes('inbox.write'),
        reason: !current
          ? 'historical_generation'
          : !sourceFresh
            ? 'source_changed_refresh_required'
            : !actor.permissions.includes('inbox.write')
              ? 'inbox_write_required'
              : null,
        sourceFresh,
        provenance: 'provenance' in original ? original.provenance : 'known',
        byteVerification: 'on_command',
      },
      original: {
        completedAt: original.completedAt,
        promptVersion: original.promptVersion,
        provider: original.provider,
        inputCharCount: original.inputCharCount,
        inputTruncated: original.inputTruncated,
        items: originalItems,
        sourceCoverage: original.sourceReceipt?.sourceCoverage ?? {
          status: 'unknown',
          sources: [],
        },
        matching: {
          policy: original.sourceReceipt?.matching.policy ?? null,
          staleness: matchingStaleness(
            readMatchingReceipt(
              original.sourceReceipt as unknown as Prisma.JsonValue,
            ),
            policy,
          ),
          sender: await projectSenderReceipt(
            original.sourceReceipt?.matching.sender,
            snapshot.message.senderText,
            actor,
            tx,
          ),
        },
      },
      state: { items, counterparty },
      proposals: projectedProposals,
      history: history.filter(
        (row) => !('status' in row && row.status === 'withheld'),
      ),
      nextHistoryCursor:
        historyRows.length > query.limit
          ? (historyRows[query.limit - 1]?.revision ?? null)
          : null,
      ...generations,
      operation,
      quality: {
        generation: original.generation,
        extracted: total,
        unreviewed,
        confirmed,
        corrected,
        rejected,
        reviewed,
        accepted,
        factFieldCorrections,
        productOverrides,
        catalogResolutions: acceptedItems.filter(
          (i) => i.productChoice.kind === 'catalog',
        ).length,
        productProposals: state.items.filter(
          (i) => i.productChoice.kind === 'proposal',
        ).length,
        coverage: rate(reviewed, total),
        unchangedConfirmationRate: rate(confirmed),
        correctionRate: rate(corrected),
        rejectionRate: rate(rejected),
        acceptedMentionRate: rate(accepted),
        evidence: original.sourceReceipt
          ? 'saved_generation_decisions'
          : 'legacy_unknown',
        ...(companyAllowed
          ? { counterpartyInterventions: state.counterparty.revision }
          : {}),
      },
    };
  }

  private async projectRevision(
    tx: Db,
    row: EmailExtractionReviewRevision,
    actor: AuthUser,
    original: ExtractionReviewOriginal,
    snapshot: InboxSourceSnapshot,
    proposals: EmailExtractionEntityProposal[],
  ) {
    const project = async (value: Prisma.JsonValue) => {
      if (row.targetType === 'item') {
        const parsed = reviewStateSchema.shape.items.element.parse(value);
        return {
          ...parsed,
          productChoice: await this.projectProduct(
            tx,
            parsed.productChoice,
            actor,
            proposals,
          ),
        };
      }
      if (row.targetType === 'counterparty') {
        const parsed = reviewStateSchema.shape.counterparty.parse(value);
        return this.projectCompany(
          tx,
          parsed,
          actor,
          original,
          snapshot,
          proposals,
        );
      }
      if (!value || typeof value !== 'object' || Array.isArray(value))
        throw new Error('Invalid proposal history');
      if (value.status === 'absent') return { status: 'absent' };
      const payload = entityProposalPayloadSchema.parse(value.payload);
      if (payload.kind === 'company') {
        if (
          !actor.permissions.includes('companies.read') ||
          savedSenderHash(original) !==
            senderMetadataHash(snapshot.message.senderText)
        )
          return withheld();
        const currentReview = await tx.emailExtractionReview.findFirst({
          where: { tenantId: actor.tenantId, id: row.reviewId },
        });
        if (!currentReview) return withheld();
        const currentCounterparty = await this.projectCompany(
          tx,
          reviewStateSchema.parse(currentReview.currentStateJson).counterparty,
          actor,
          original,
          snapshot,
          proposals,
        );
        if (
          'status' in currentCounterparty &&
          currentCounterparty.status === 'withheld'
        )
          return withheld();
      }
      return {
        id: value.id,
        kind: payload.kind,
        itemId: value.itemId,
        revision: value.revision,
        status: value.status,
        payload,
        reason: reviewStateSchema.shape.counterparty.shape.reason.parse(
          value.reason ?? null,
        ),
      };
    };
    const before = await project(row.beforeJson),
      after = await project(row.afterJson);
    const companyHidden =
      (row.targetType === 'counterparty' &&
        'status' in after &&
        after.status === 'withheld') ||
      (row.targetType === 'proposal' &&
        'status' in after &&
        after.status === 'withheld');
    if (companyHidden) return { status: 'withheld' };
    return {
      revision: row.revision,
      operationId: row.operationId,
      actorId: row.actorId,
      actorPrincipalType: row.actorPrincipalType,
      createdAt: row.createdAt.toISOString(),
      target: {
        kind: row.targetType,
        ...(row.targetItemId ? { itemId: row.targetItemId } : {}),
        ...(row.targetProposalId ? { proposalId: row.targetProposalId } : {}),
      },
      before,
      after,
      changedCategories: row.changedCategoriesJson,
    };
  }

  private conflict(
    code: string,
    message = 'Reload the canonical review before an explicit new decision',
  ) {
    return new ConflictException({ code, message });
  }
  private async persist<T>(
    fn: (tx: Db) => Promise<T>,
    operationId?: string,
  ): Promise<T> {
    if (!this.prisma.connectionEnabled)
      throw new ServiceUnavailableException({
        code: 'EMAIL_REVIEW_PERSISTENCE_UNAVAILABLE',
        operationId: operationId ?? null,
        acknowledgement: operationId ? 'unknown' : null,
        message:
          'Durable review persistence is unavailable; recover through GET',
      });
    try {
      return await this.prisma.$transaction(fn, { timeout: 30_000 });
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw new ServiceUnavailableException({
        code: 'EMAIL_REVIEW_PERSISTENCE_UNAVAILABLE',
        operationId: operationId ?? null,
        acknowledgement: operationId ? 'unknown' : null,
        message:
          'Review outcome is unavailable; recover the operation through GET before deliberate replay',
      });
    }
  }
}
