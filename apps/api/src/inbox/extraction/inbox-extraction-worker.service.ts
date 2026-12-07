import {
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Prisma } from '@prisma/client';
import { AuthService } from '../../auth/auth.service';
import { lockAuthUserActorFence } from '../../auth/auth-user-fence';
import { TenantContextService } from '../../common/tenant-context.service';
import { DeploymentProfileService } from '../../common/deployment-profile.service';
import { PrismaService } from '../../database/prisma.service';
import { EmailConnectorAccessService } from '../../email/email-connector-access.service';
import { InboxExtractionService } from '../inbox-extraction.service';
import {
  AutomationStop,
  type ExtractionAutomationGuard,
} from './inbox-extraction-automation.types';
import { INBOX_SOURCE_POLICY_VERSION } from './inbox-extraction-source-version';
import {
  automationEnabled,
  EXTRACTION_PERMISSIONS,
  lockAutomationPolicy,
  type AutomationTask,
} from './inbox-extraction-admission';

@Injectable()
export class InboxExtractionWorkerService {
  private readonly logger = new Logger(InboxExtractionWorkerService.name);
  private running = false;
  constructor(
    private readonly db: PrismaService,
    private readonly context: TenantContextService,
    private readonly profile: DeploymentProfileService,
    private readonly auth: AuthService,
    private readonly access: EmailConnectorAccessService,
    private readonly extraction: InboxExtractionService,
  ) {}

  @Cron(CronExpression.EVERY_10_SECONDS)
  async scheduled() {
    if (process.env.NODE_ENV === 'test') return;
    try {
      await this.runOne();
    } catch {
      this.logger.warn('Extraction worker could not record its outcome');
    }
  }

  async runOne() {
    if (!automationEnabled() || !this.db.connectionEnabled || this.running)
      return;
    this.running = true;
    try {
      // Only discover IDs across tenants; all extraction and provider work runs
      // with the owning tenant context. Single-company selection also fences discovery.
      const scope = this.profile.isSingleCompany
        ? Prisma.sql`AND t."tenantId" = ${this.profile.selectedTenantId}`
        : Prisma.empty;
      const candidate = await this.context.runUnscoped(async () => {
        await this.db
          .$executeRaw(Prisma.sql`UPDATE email_extraction_automation_tasks SET status = 'interrupted', "leaseUntil" = NULL
          WHERE id IN (SELECT t.id FROM email_extraction_automation_tasks t WHERE t.status = 'running'
          AND t."leaseUntil" <= clock_timestamp() ${scope} ORDER BY t."leaseUntil" LIMIT 20 FOR UPDATE SKIP LOCKED)
          AND status = 'running'`);
        const rows = await this.db.$queryRaw<
          Array<{ id: string; tenantId: string }>
        >(Prisma.sql`
          SELECT t.id, t."tenantId" FROM email_extraction_automation_tasks t
          WHERE t.status = 'queued' ${scope} AND NOT EXISTS (SELECT 1 FROM email_extraction_automation_tasks active
            WHERE active."tenantId" = t."tenantId" AND active.status = 'running')
          ORDER BY t."createdAt", t.id LIMIT 1`);
        return rows[0];
      });
      if (!candidate) return;
      await this.context.run(candidate.tenantId, async () => {
        const task = await this.db.$transaction(async (tx) => {
          const policy = await lockAutomationPolicy(tx, candidate.tenantId);
          if (
            !policy ||
            (await tx.emailExtractionAutomationTask.count({
              where: { tenantId: candidate.tenantId, status: 'running' },
            }))
          )
            return null;
          const [claimed] = await tx.$queryRaw<
            AutomationTask[]
          >`UPDATE email_extraction_automation_tasks SET status = 'running',
              "leaseUntil" = clock_timestamp() + interval '5 minutes'
            WHERE id = ${candidate.id}::uuid AND "tenantId" = ${candidate.tenantId} AND status = 'queued' RETURNING *`;
          return claimed;
        });
        if (task) await this.execute(task);
      });
    } finally {
      this.running = false;
    }
  }

  private async currentActor(
    tx: Prisma.TransactionClient,
    task: AutomationTask,
  ) {
    await lockAuthUserActorFence(tx, task.tenantId, task.actorId);
    const record = await tx.authUser.findFirst({
      where: {
        id: task.actorId,
        tenantId: task.tenantId,
        principalType: 'human',
        isActive: true,
      },
    });
    if (!record) throw new AutomationStop('denied');
    const actor = this.auth.identityActorFromRecord(record);
    if (!actor.roles.length) throw new AutomationStop('denied');
    // Role edits and actor-cache publication are separate operations. Bound the
    // delegated permissions by the locked durable catalog on every dispatch.
    const roles = await tx.$queryRaw<
      Array<{ code: string; permissionsJson: unknown }>
    >(Prisma.sql`
      SELECT code, "permissionsJson" FROM auth_roles WHERE code IN (${Prisma.join(actor.roles)})
        AND ("tenantId" = ${task.tenantId} OR ("tenantId" = 'default' AND "isSystem")) ORDER BY code FOR SHARE`);
    const permissions = new Set(
      roles.flatMap((role) =>
        Array.isArray(role.permissionsJson) ? role.permissionsJson : [],
      ),
    );
    if (
      !EXTRACTION_PERMISSIONS.every(
        (p) => actor.permissions.includes(p) && permissions.has(p),
      )
    )
      throw new AutomationStop('denied');
    // Only source and product privileges are delegated. CRM lookup/controlled actions stay with a human.
    return {
      ...actor,
      roles: roles.map((role) => role.code),
      permissions: [...EXTRACTION_PERMISSIONS],
    };
  }

  private async authorize(
    tx: Prisma.TransactionClient,
    task: AutomationTask,
    reserveTokens?: number,
  ) {
    const actor = await this.currentActor(tx, task);
    const connector = await tx.emailConnector.findFirst({
      where: {
        tenantId: task.tenantId,
        id: task.connectorId,
        ownership: 'ORGANIZATION',
      },
      include: { grants: true },
    });
    if (!connector) throw new AutomationStop('denied');
    this.access.assertConnectorCapability(actor, connector, 'read', true);
    const policy = await lockAutomationPolicy(tx, task.tenantId);
    const modeEnabled =
      task.mode === 'automatic' ? policy?.automatic : policy?.bulk;
    if (
      !automationEnabled() ||
      !modeEnabled ||
      !policy ||
      policy.actorId !== task.actorId ||
      policy.connectorId !== task.connectorId ||
      policy.enabledSince > task.createdAt
    )
      throw new AutomationStop('denied');
    const tenant = await tx.$queryRaw<
      Array<{ id: string }>
    >`SELECT id FROM tenants WHERE id = ${task.tenantId}::uuid AND "aiEnabled"
      AND status IN ('active', 'trial_active') AND "blockedAt" IS NULL AND "frozenAt" IS NULL
      AND (status <> 'trial_active' OR "trialEndsAt" > clock_timestamp()) FOR SHARE`;
    if (!tenant.length) throw new AutomationStop('denied');
    const [owned] = await tx.$queryRaw<
      Array<{ today: Date; reservedTokens: number }>
    >`
      SELECT (clock_timestamp() AT TIME ZONE 'UTC')::date AS today, "reservedTokens" FROM email_extraction_automation_tasks
      WHERE id = ${task.id}::uuid AND "tenantId" = ${task.tenantId} AND status = 'running' AND "leaseUntil" > clock_timestamp() FOR UPDATE`;
    if (!owned) throw new AutomationStop('interrupted');
    if (reserveTokens !== undefined) {
      if (owned.reservedTokens) throw new AutomationStop('interrupted');
      const previous =
        policy.budgetDay?.getTime() === owned.today.getTime()
          ? policy.reservedTokens
          : 0;
      if (previous + reserveTokens > policy.dailyTokenLimit)
        throw new AutomationStop('budget_denied');
      await tx.emailExtractionAutomationPolicy.update({
        where: { tenantId: task.tenantId },
        data: {
          budgetDay: owned.today,
          reservedTokens: previous + reserveTokens,
        },
      });
      await tx.emailExtractionAutomationTask.update({
        where: { id: task.id, tenantId: task.tenantId },
        data: { reservedTokens: reserveTokens },
      });
    }
    return actor;
  }

  private async execute(task: AutomationTask) {
    let status: string;
    try {
      const actor = await this.db.$transaction((tx) =>
        this.authorize(tx, task),
      );
      const guard: ExtractionAutomationGuard = {
        assertSource(snapshot) {
          if (
            task.sourceVersion !== INBOX_SOURCE_POLICY_VERSION ||
            snapshot.bodyHash !== task.bodyHash ||
            snapshot.message.connectorId !== task.connectorId ||
            !snapshot.captureKnown ||
            snapshot.message.emailAttachmentDescriptorStatus !== 'accepted' ||
            snapshot.declaredAttachmentCount !== 0 ||
            snapshot.manifestCount !== 0
          ) {
            throw new AutomationStop('source_changed');
          }
        },
        authorize: async (tx, tokens) => {
          await this.authorize(tx, task, tokens);
        },
      };
      const result = await this.extraction.extractMessage(
        task.threadId,
        task.messageId,
        actor,
        undefined,
        guard,
      );
      status =
        result.status === 'processing'
          ? 'existing_job'
          : result.status === 'no_text'
            ? 'completed'
            : result.status;
    } catch (error) {
      status =
        error instanceof AutomationStop
          ? error.outcome
          : error instanceof ForbiddenException ||
              error instanceof NotFoundException
            ? 'denied'
            : 'failed';
    }
    // A pause or crash-recovery transition wins over a delayed provider reply.
    await this.db.emailExtractionAutomationTask.updateMany({
      where: { id: task.id, tenantId: task.tenantId, status: 'running' },
      data: { status, leaseUntil: null },
    });
  }
}
