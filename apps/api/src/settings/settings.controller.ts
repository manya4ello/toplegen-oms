import { BadRequestException, Body, Controller, Get, Patch, Post, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser } from '../auth/auth.types';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';
import { AiProviderRegistryService } from '../ai/ai-provider-registry.service';
import { SettingsService } from './settings.service';
import { SystemSettingsService } from './system-settings.service';
import { EMAIL_EXTRACTION_SETTINGS_KEY, EmailExtractionSettingsService } from './email-extraction-settings.service';

// Keys whose values must be valid finite numbers (percentages, thresholds, etc.)
const NUMERIC_SETTING_KEYS = new Set(['min_margin_pct', 'price_change_approval_threshold_pct']);

@Controller('settings')
export class SettingsController {
  constructor(
    private readonly settingsService: SettingsService,
    private readonly systemSettingsService: SystemSettingsService,
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContextService,
    private readonly aiProviders: AiProviderRegistryService,
    private readonly emailExtractionSettings: EmailExtractionSettingsService,
  ) {}

  @Get('company')
  @UseGuards(AuthGuard, PermissionsGuard)
  @RequirePermissions('settings.read')
  getCompany() {
    return this.settingsService.getCompanySettings();
  }

  @Patch('company')
  @UseGuards(AuthGuard, PermissionsGuard)
  @RequirePermissions('settings.manage')
  updateCompany(@Body() body: {
    name?: string;
    logoUrl?: string | null;
    address?: string | null;
    phone?: string | null;
    email?: string | null;
    taxId?: string | null;
    bankDetails?: string | null;
    accentColor?: string | null;
    font?: string | null;
    stampUrl?: string | null;
    signatoryName?: string | null;
    signatoryTitle?: string | null;
    defaultDocumentLanguage?: string | null;
    defaultLocale?: string;
    defaultCurrency?: string;
  }) {
    return this.settingsService.updateCompanySettings(body);
  }

  @Get('system')
  @UseGuards(AuthGuard, PermissionsGuard)
  @RequirePermissions('settings.read')
  getSystemSettings() {
    return { settings: this.systemSettingsService.getAll() };
  }

  @Patch('system')
  @UseGuards(AuthGuard, PermissionsGuard)
  @RequirePermissions('settings.manage')
  async updateSystemSetting(@Body() body: { key: string; value: string }) {
    if (!body || typeof body.key !== 'string' || typeof body.value !== 'string') {
      throw new BadRequestException('Setting key and value must be scalar strings');
    }
    if (body.key === EMAIL_EXTRACTION_SETTINGS_KEY) {
      throw new BadRequestException('Use /settings/email-extraction to update the reserved matching policy');
    }
    if (NUMERIC_SETTING_KEYS.has(body.key)) {
      const num = Number(body.value);
      if (!Number.isFinite(num) || num < 0) {
        throw new BadRequestException(`Setting "${body.key}" must be a non-negative number`);
      }
    }
    await this.systemSettingsService.set(body.key, body.value);
    return { settings: this.systemSettingsService.getAll() };
  }

  // ── AI Configuration ─────────────────────────────────────────────────────

  @Get('email-extraction')
  @UseGuards(AuthGuard, PermissionsGuard)
  @RequirePermissions('settings.read')
  getEmailExtractionSettings(@CurrentUser() actor: AuthUser) {
    return this.emailExtractionSettings.getPolicy(actor);
  }

  @Patch('email-extraction')
  @UseGuards(AuthGuard, PermissionsGuard)
  @RequirePermissions('settings.manage')
  updateEmailExtractionSettings(@Body() body: unknown, @CurrentUser() actor: AuthUser) {
    return this.emailExtractionSettings.updatePolicy(body, actor);
  }

  @Get('ai')
  @UseGuards(AuthGuard, PermissionsGuard)
  @RequirePermissions('settings.read')
  async getAiSettings() {
    const tenantId = this.tenantContext.getTenantId();
    if (!this.prisma.connectionEnabled) return { aiEnabled: false, hasApiKey: false, model: 'gpt-4o-mini' };

    const tenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { aiEnabled: true, aiConsentGivenAt: true, aiConsentGivenBy: true },
    });

    const providers = await this.aiProviders.listProviders();
    const routes = await this.aiProviders.listRoutes();
    const legacyOpenAi = providers.find((provider) => provider.code === 'openai');

    return {
      aiEnabled: tenant?.aiEnabled ?? false,
      aiConsentGivenAt: tenant?.aiConsentGivenAt?.toISOString() ?? null,
      hasApiKey: legacyOpenAi?.credentialConfigured ?? false,
      model: legacyOpenAi?.defaultModel ?? 'gpt-4o-mini',
      providers,
      routes,
    };
  }

  @Patch('ai')
  @UseGuards(AuthGuard, PermissionsGuard)
  @RequirePermissions('settings.manage')
  async updateAiSettings(
    @Body() body: { aiEnabled?: boolean; apiKey?: string; model?: string },
    @CurrentUser() actor: AuthUser,
  ) {
    const tenantId = this.tenantContext.getTenantId();
    if (!this.prisma.connectionEnabled) throw new BadRequestException('Database not available');

    // Update tenant AI consent
    if (body.aiEnabled !== undefined) {
      const data: Record<string, unknown> = { aiEnabled: body.aiEnabled };
      if (body.aiEnabled) {
        data.aiConsentGivenAt = new Date();
        data.aiConsentGivenBy = actor.id;
      }
      await this.prisma.tenant.update({ where: { id: tenantId }, data });
    }

    // Backwards-compatible OpenAI shortcut. The full provider registry lives
    // under /ai/admin and uses the same encrypted credential store.
    if (body.apiKey || body.model) {
      const providers = await this.aiProviders.listProviders();
      const existing = providers.find((provider) => provider.code === 'openai');
      await this.aiProviders.saveProvider({
        id: existing?.id,
        code: 'openai',
        displayName: 'OpenAI',
        kind: 'openai',
        apiKey: body.apiKey,
        defaultModel: body.model?.trim() || existing?.defaultModel || 'gpt-4o-mini',
        networkPolicy: 'public_only',
        supportsTools: true,
        isActive: true,
      }, actor);
    }

    return this.getAiSettings();
  }

  @Post('ai/test')
  @UseGuards(AuthGuard, PermissionsGuard)
  @RequirePermissions('settings.manage')
  async testAiConnection(@CurrentUser() actor: AuthUser) {
    if (!this.prisma.connectionEnabled) return { ok: false, message: 'Database not available' };
    const providers = await this.aiProviders.listProviders();
    const openai = providers.find((provider) => provider.code === 'openai');
    if (!openai) return { ok: false, message: 'API key not configured' };
    return this.aiProviders.testProvider(openai.id, actor);
  }
}
