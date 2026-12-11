import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import { ICountClient, normalizeICountCredentials } from '../icount/icount.client';
import { configurationRevision } from '../sync/document-mirror-evidence';
import { decryptCredentials, encryptCredentials } from './credentials.util';
import {
  QB_ACCOUNT_FIELDS,
} from './integration-config.types';
import type {
  ICountRawCredentials,
  IntegrationConfigDto,
  IntegrationProvider,
  QuickBooksAccountMapping,
  TestConnectionResponse,
  UpsertIntegrationConfigRequest,
} from './integration-config.types';

@Injectable()
export class IntegrationConfigService {
  private readonly logger = new Logger(IntegrationConfigService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly icountClient: ICountClient,
  ) {}

  // ── Public API ────────────────────────────────────────────────────────────

  async listConfigs(tenantId: string): Promise<IntegrationConfigDto[]> {
    const rows = await this.prisma.integrationConfig.findMany({
      where: { tenantId },
      orderBy: { createdAt: 'asc' },
    });

    return rows.map((r) => this.toDto(r));
  }

  async upsert(
    tenantId: string,
    req: UpsertIntegrationConfigRequest,
  ): Promise<IntegrationConfigDto> {
    // Validate FIRST. We refuse to persist creds we can't authenticate with —
    // a "saved successfully" message for unverifiable input is the bug we're
    // fixing here. Authentication errors are deliberately sanitized.
    let credentials = req.credentials;
    if (req.provider === 'icount') {
      try {
        credentials = normalizeICountCredentials(req.credentials);
        await this.icountClient.authenticate(credentials);
      } catch {
        throw new BadRequestException('iCount credentials could not be verified. Nothing was saved.');
      }
    }

    const encrypted = encryptCredentials(credentials);
    const now = new Date();

    const row = await this.prisma.integrationConfig.upsert({
      where: { tenantId_provider: { tenantId, provider: req.provider } },
      create: {
        tenantId,
        provider: req.provider,
        credentialsJson: encrypted,
        isActive: req.isActive ?? true,
        // Save-time validation just succeeded → reflect that immediately so
        // the UI can show a green pill without requiring a separate Test click.
        lastTestedAt: now,
        lastTestOk: true,
      },
      update: {
        credentialsJson: encrypted,
        isActive: req.isActive ?? true,
        lastTestedAt: now,
        lastTestOk: true,
      },
    });

    this.logger.log(`Integration config upserted + verified (provider=${req.provider}, tenant=${tenantId})`);
    return this.toDto(row);
  }

  async testConnection(
    tenantId: string,
    provider: IntegrationProvider,
  ): Promise<TestConnectionResponse> {
    const creds = await this.getCredentials(tenantId, provider);

    let ok = false;
    let message = '';
    try {
      const session = await this.icountClient.authenticate(creds);
      ok = !!session;
      message = ok ? 'Connection successful' : 'Authentication returned no session';
    } catch {
      ok = false;
      message = 'iCount connection could not be verified. Check the saved authentication details.';
    }

    const testedAt = new Date();
    // Persist outcome so the UI can render a non-stale "Last tested" line.
    // updateMany silently no-ops if the config was just deleted.
    await this.prisma.integrationConfig.updateMany({
      where: { tenantId, provider },
      data: { lastTestedAt: testedAt, lastTestOk: ok },
    });

    return { ok, message, testedAt: testedAt.toISOString() };
  }

  async touchLastSync(tenantId: string, provider: string): Promise<void> {
    await this.prisma.integrationConfig.updateMany({
      where: { tenantId, provider },
      data: { lastSyncAt: new Date() },
    });
  }

  async getQbMapping(tenantId: string): Promise<QuickBooksAccountMapping | null> {
    const row = await this.prisma.integrationConfig.findUnique({
      where: { tenantId_provider: { tenantId, provider: 'quickbooks' } },
    });

    if (!row) return null;

    return decryptCredentials<QuickBooksAccountMapping>(row.credentialsJson);
  }

  async saveQbMapping(tenantId: string, mapping: QuickBooksAccountMapping): Promise<QuickBooksAccountMapping> {
    const codeRegex = /^\d{1,6}$/;
    for (const field of QB_ACCOUNT_FIELDS) {
      if (!codeRegex.test(mapping[field])) {
        throw new BadRequestException('Account code must be a number between 1 and 999999');
      }
    }

    const encrypted = encryptCredentials(mapping);

    await this.prisma.integrationConfig.upsert({
      where: { tenantId_provider: { tenantId, provider: 'quickbooks' } },
      create: {
        tenantId,
        provider: 'quickbooks',
        credentialsJson: encrypted,
        isActive: true,
      },
      update: {
        credentialsJson: encrypted,
      },
    });

    this.logger.log(`QB account mapping saved (tenant=${tenantId})`);
    return mapping;
  }

  // ── Internal helpers ──────────────────────────────────────────────────────

  async getCredentials(
    tenantId: string,
    provider: IntegrationProvider,
    captureRevision?: (revision: string) => void,
  ): Promise<ICountRawCredentials> {
    const row = await this.prisma.integrationConfig.findUnique({
      where: { tenantId_provider: { tenantId, provider } },
    });

    if (!row || !row.isActive) {
      throw new NotFoundException(`No active integration config for provider=${provider}`);
    }

    captureRevision?.(configurationRevision(row.id, row.credentialsJson));
    return decryptCredentials<ICountRawCredentials>(row.credentialsJson);
  }

  private toDto(row: {
    id: string;
    tenantId: string;
    provider: string;
    isActive: boolean;
    lastSyncAt: Date | null;
    lastTestedAt: Date | null;
    lastTestOk: boolean | null;
  }): IntegrationConfigDto {
    return {
      id: row.id,
      tenantId: row.tenantId,
      provider: row.provider as IntegrationProvider,
      isActive: row.isActive,
      lastSyncAt: row.lastSyncAt?.toISOString() ?? null,
      lastTestedAt: row.lastTestedAt?.toISOString() ?? null,
      lastTestOk: row.lastTestOk,
    };
  }
}
