import {
  Inject,
  Injectable,
  Logger,
  OnApplicationShutdown,
  Optional,
} from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { TenantContextService } from '../common/tenant-context.service';

/**
 * Models for which the Prisma guard applies the current tenant automatically.
 * Other tenant-owned models require explicit scoping at their call sites.
 * Used by the tenant query extension to auto-inject tenantId.
 */
export const TENANT_SCOPED_MODELS = new Set([
  'ProcDirectTradeDraft',
  'TenantLifecycleLog',
  'AuthUser',
  'AuthUserIdentifier',
  'AuthIdentityOperation',
  'ApiToken',
  'ApiIdempotencyKey',
  'SystemSettings',
  'AuthRole',
  'AuthAuditEvent',
  'CrmCompany',
  'CrmCompanyChannel',
  'CatalogProduct',
  'SalesIntakeThread',
  'EmailExtractionJob',
  'EmailExtractionAutomationPolicy',
  'EmailExtractionAutomationTask',
  'EmailExtractedItem',
  'EmailExtractionReview',
  'EmailExtractionReviewRevision',
  'EmailExtractionEntityProposal',
  'EmailExtractionAction',
  'SalesRfq',
  'SalesQuotation',
  'SalesOrder',
  'SalesOrderDocumentaryLink',
  'SalesOrderDocumentaryLinkChange',
  'SalesDeliveryCommitment',
  'ShipmentQualityRelease',
  'ShipmentDeliveryProof',
  'ProcSupplierInquiry',
  'ProcSupplierOffer',
  'ProcSupplierQualificationScope',
  'ProcSupplierQualificationDecision',
  'ProcSupplierQualificationCheck',
  'DirectTradeShipmentLink',
  'ProcDirectTradePayment',
  'ProcPurchaseOrder',
  'ProcPurchaseOrderReceiptReversal',
  'ExternalIntakePreview',
  'ExternalIntakeOperation',
  'ExternalIntakeSource',
  'ExternalInboundGroup',
  'LogShipment',
  'LogShipmentNonEmailDelivery',
  'LogInventoryMovement',
  'InventoryAgentAction',
  'FinBalanceEntry',
  'SysAlert',
  'NotificationRule',
  'NotificationLog',
  'DocLinkedDocument',
  'DocPublishedArtifact',
  'DocDocumentTemplate',
  'DocGeneratedDocument',
  'PriceListImport',
  'PriceListUnmatchedItem',
  'SupplierPriceListProfile',
  'ExchangeRate',
  'LandedCostEntry',
  'EmailConnection',
  'SmtpImapConnection',
  'EmailConnector',
  'EmailConnectorAlias',
  'EmailConnectorGrant',
  'EmailConnectorCredential',
  'EmailSyncCheckpoint',
  'EmailSmtpImapProfile',
  'EmailSentLog',
  'PricingRule',
  'PricingRuleChangeLog',
  'TrialCase',
  'Claim',
  'MessengerConnection',
  'MessengerUserLink',
  'IntegrationConfig',
  'ExternalSyncLog',
  'FiscalDocument',
  'CrmActivity',
  'LegalAcceptance',
  'DataSubjectRequest',
  'SecurityIncident',
  'DataErasureJob',
  'PiiAnonymizationLog',
  'PiiResidualOperation',
  'PiiJournalState',
  'PiiJournalOutbox',
  'RetentionPolicy',
  'RetentionExecutionState',
  'RetentionHold',
  'RetentionReviewEvidence',
  'RetentionRun',
  'VatRule',
  'Task',
  'AiInteractionLog',
  'PricingContour',
  'BrandTierDiscount',
  'SupplierMarginFloor',
  'ContractPrice',
  'PriceCalculationLog',
  'SupportTicket',
  'Handoff',
  'ReturnRequest',
  'Attachment',
  'WikiCollection',
  'WikiDocument',
  'PortalApiToken',
  'PortalApiIdempotencyKey',
  'PortalUserTenant',
  'PortalTelegramBinding',
  'PortalTelegramChallenge',
]);

// McpOAuthClient/AuthorizationCode/Grant and McpOAuthTokenHistory are credential
// discovery models, queried before TenantContext exists. History has no tenantId:
// its FK owns tenant/user through the immutable grant. Auth verifies that binding;
// actor-facing reads/revoke always filter the grant's tenantId and userId.

/** Operations where tenantId should be added to `where` clause */
const READ_OPERATIONS = new Set([
  'findMany',
  'findFirst',
  'findFirstOrThrow',
  'count',
  'aggregate',
  'groupBy',
  'updateMany',
  'deleteMany',
]);

/** Operations where tenantId should be added to `data` */
const CREATE_OPERATIONS = new Set(['create', 'createMany']);

// Intentionally NOT guarded (unique-key constraints prevent adding tenantId):
// - findUnique / findUniqueOrThrow — Prisma requires only unique key fields in where
// - update / delete — use unique where clause
// - upsert — uses unique where + create/update sub-payloads
// These rely on explicit tenantId in service code (defense-in-depth).

/** Record of the last query the tenant guard actually injected tenantId into. */
export interface TenantGuardInjection {
  model: string;
  operation: string;
  tenantId: string;
}

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnApplicationShutdown
{
  private readonly logger = new Logger(PrismaService.name);
  private isConnected = false;
  private connectAttempted = false;
  private tenantClient?: ReturnType<PrismaService['buildTenantClient']>;
  private lastInjection: TenantGuardInjection | null = null;

  constructor(
    @Optional()
    @Inject(TenantContextService)
    private readonly tenantContext?: TenantContextService,
  ) {
    super({
      log:
        process.env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'],
    });
  }

  /**
   * Injects tenantId into a Prisma query args object (defense-in-depth).
   * Called automatically by the $allModels query extension.
   *
   * This is a SAFETY NET — services should still pass tenantId explicitly.
   */
  private injectTenantId(
    model: string,
    operation: string,
    args: Record<string, unknown>,
  ): Record<string, unknown> {
    // Scope only when a REAL tenant context is active. getScopedTenantId()
    // returns null outside any request/tenant context (startup, system jobs,
    // migrations) and inside runUnscoped(), so this guard is boot-safe and never
    // silently scopes system code to the literal 'default' tenant (BUG-131/U2).
    const tenantId = this.tenantContext?.getScopedTenantId();
    if (!tenantId) {
      return args;
    }
    if (!TENANT_SCOPED_MODELS.has(model)) {
      return args;
    }

    if (READ_OPERATIONS.has(operation)) {
      const where = (args.where ?? {}) as Record<string, unknown>;
      if (where.tenantId === undefined) {
        args.where = { ...where, tenantId };
        this.lastInjection = { model, operation, tenantId };
      }
    }

    if (CREATE_OPERATIONS.has(operation)) {
      if (operation === 'createMany') {
        const data = args.data;
        if (Array.isArray(data)) {
          if (
            data.some(
              (item: Record<string, unknown>) => item.tenantId === undefined,
            )
          ) {
            this.lastInjection = { model, operation, tenantId };
          }
          args.data = data.map((item: Record<string, unknown>) =>
            item.tenantId === undefined ? { ...item, tenantId } : item,
          );
        }
      } else if (operation === 'create') {
        const data = (args.data ?? {}) as Record<string, unknown>;
        if (data.tenantId === undefined) {
          args.data = { ...data, tenantId };
          this.lastInjection = { model, operation, tenantId };
        }
      }
    }

    return args;
  }

  /**
   * Last query the guard actually scoped (null until the first injection).
   * Consumed by the boot smoke gate (tenant-guard-smoke.gate.ts) to PROVE the
   * proxy → $extends → injectTenantId chain is live before serving traffic,
   * and by specs. Not meant for request-path logic.
   */
  get lastGuardInjection(): TenantGuardInjection | null {
    return this.lastInjection;
  }

  /**
   * Extended Prisma client with auto tenant-injection (the guard logic in
   * injectTenantId, scoped via TenantContextService.getScopedTenantId).
   *
   * BUG-131/U2: Prisma 6.19 removed `$use` middleware and `$extends` returns a
   * NEW client object, so the guard cannot be flipped on in-place. Instead the
   * DatabaseModule provider wraps this service in a DI-Proxy
   * (tenant-guard.proxy.ts) that routes model-delegate access and $transaction
   * to this extended client while keeping custom members (connectIfConfigured /
   * connectionEnabled) and lifecycle hooks on the base instance. The wrap is
   * gated by TENANT_GUARD_GLOBAL=true and verified at boot by
   * TenantGuardSmokeGate. With the flag off, U1's explicit per-service tenant
   * scoping remains the authoritative protection.
   *
   * Memoized: the extension pipeline is built once, not per property access.
   */
  get $tenant() {
    return (this.tenantClient ??= this.buildTenantClient());
  }

  private buildTenantClient() {
    return this.$extends({
      query: {
        $allModels: {
          $allOperations: ({
            model,
            operation,
            args,
            query,
          }: {
            model: string;
            operation: string;
            args: Record<string, unknown>;
            query: (args: Record<string, unknown>) => Promise<unknown>;
          }) => {
            const injected = this.injectTenantId(model, operation, args);
            return query(injected);
          },
        },
      },
    });
  }

  async connectIfConfigured(): Promise<boolean> {
    if (this.connectAttempted) {
      return this.isConnected;
    }

    this.connectAttempted = true;

    if (process.env.DATABASE_AUTO_CONNECT !== 'true') {
      this.logger.log(
        'Prisma client initialized without auto-connect. Set DATABASE_AUTO_CONNECT=true to verify DB connectivity on startup.',
      );
      return false;
    }

    await this.$connect();
    this.isConnected = true;
    this.logger.log('Prisma database connection established');
    return true;
  }

  get connectionEnabled(): boolean {
    return this.isConnected;
  }

  // BUG-166: disconnect on onApplicationShutdown, NOT onModuleDestroy. Nest's
  // shutdown order is onModuleDestroy → beforeApplicationShutdown → dispose
  // (HTTP server close / in-flight drain) → onApplicationShutdown. Disconnecting
  // in onModuleDestroy would pull the DB connection out from under requests that
  // are still draining; onApplicationShutdown runs AFTER the HTTP server has
  // drained, so in-flight writes can finish first.
  async onApplicationShutdown(): Promise<void> {
    await this.$disconnect();
  }
}
