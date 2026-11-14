import { ServiceUnavailableException, Injectable } from '@nestjs/common';
import { EmailConnectorProvider } from '@prisma/client';
import type {
  EmailOAuthCapabilityName,
  EmailOAuthOwnershipName,
  EmailOAuthProviderName,
  EmailOAuthProviderProfile,
} from './email-oauth.types';

const GOOGLE_AUTHORIZATION_ENDPOINT =
  'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const GOOGLE_ISSUER = 'https://accounts.google.com';
const MICROSOFT_ROOT = 'https://login.microsoftonline.com';
const MICROSOFT_TENANT_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

@Injectable()
export class EmailOAuthConfigService {
  availability() {
    return (['google', 'microsoft'] as const).map((provider) => ({
      provider,
      personal: this.isAvailable(provider, 'personal'),
      organization: this.isAvailable(provider, 'organization'),
      unavailableReason: 'operator_configuration_required' as const,
    }));
  }

  getProfile(
    provider: EmailOAuthProviderName,
    requestedCapability: EmailOAuthCapabilityName = 'read_send',
    ownership: EmailOAuthOwnershipName = 'personal',
  ): EmailOAuthProviderProfile {
    this.requireProviderEnabled(provider);
    const appOrigin = this.getAppOrigin();
    if (provider === 'google') {
      const clientId = this.requireEnv('GOOGLE_CLIENT_ID');
      this.requireEnv('GOOGLE_CLIENT_SECRET');
      return {
        name: provider,
        provider: EmailConnectorProvider.GOOGLE,
        requestedCapability,
        providerTenantId: '',
        issuer: GOOGLE_ISSUER,
        clientId,
        authorizationEndpoint: GOOGLE_AUTHORIZATION_ENDPOINT,
        tokenEndpoint: GOOGLE_TOKEN_ENDPOINT,
        callbackUrl: `${appOrigin}/api/email/oauth/callback/google`,
        scopes: [
          'openid',
          'email',
          'profile',
          'https://www.googleapis.com/auth/gmail.send',
          ...(requestedCapability === 'read_send'
            ? ['https://www.googleapis.com/auth/gmail.readonly']
            : []),
        ],
      };
    }

    const configuredTenantId = this.requireEnv('MICROSOFT_TENANT_ID');
    if (!MICROSOFT_TENANT_PATTERN.test(configuredTenantId)) {
      throw providerConfigurationError();
    }
    const tenantId = configuredTenantId.toLowerCase();
    const clientId = this.requireEnv('MICROSOFT_CLIENT_ID');
    this.requireEnv('MICROSOFT_CLIENT_SECRET');
    const tenantSegment = encodeURIComponent(tenantId);
    return {
      name: provider,
      provider: EmailConnectorProvider.MICROSOFT,
      requestedCapability,
      providerTenantId: tenantId,
      issuer: `${MICROSOFT_ROOT}/${tenantSegment}/v2.0`,
      clientId,
      authorizationEndpoint: `${MICROSOFT_ROOT}/${tenantSegment}/oauth2/v2.0/authorize`,
      tokenEndpoint: `${MICROSOFT_ROOT}/${tenantSegment}/oauth2/v2.0/token`,
      callbackUrl: `${appOrigin}/api/email/oauth/callback/microsoft`,
      scopes: [
        'openid',
        'email',
        'profile',
        'offline_access',
        ownership === 'organization'
          ? 'https://graph.microsoft.com/User.ReadBasic.All'
          : 'https://graph.microsoft.com/User.Read',
        ownership === 'organization'
          ? 'https://graph.microsoft.com/Mail.Send.Shared'
          : 'https://graph.microsoft.com/Mail.Send',
        ownership === 'organization'
          ? requestedCapability === 'read_send'
            ? 'https://graph.microsoft.com/Mail.Read.Shared'
            : 'https://graph.microsoft.com/Mail.ReadBasic.Shared'
          : requestedCapability === 'read_send'
            ? 'https://graph.microsoft.com/Mail.Read'
            : 'https://graph.microsoft.com/Mail.ReadBasic',
      ],
    };
  }

  private getAppOrigin(): string {
    const raw = process.env.APP_URL?.trim();
    if (!raw) throw providerConfigurationError();
    try {
      const parsed = new URL(raw);
      const production = process.env.NODE_ENV === 'production';
      if (
        parsed.username ||
        parsed.password ||
        parsed.search ||
        parsed.hash ||
        parsed.pathname !== '/' ||
        (production && parsed.protocol !== 'https:') ||
        (!production && !['http:', 'https:'].includes(parsed.protocol))
      ) {
        throw new Error('invalid');
      }
      return parsed.origin;
    } catch {
      throw providerConfigurationError();
    }
  }

  private isAvailable(
    provider: EmailOAuthProviderName,
    ownership: EmailOAuthOwnershipName,
  ): boolean {
    try {
      this.getProfile(provider, 'read_send', ownership);
      return true;
    } catch {
      return false;
    }
  }

  private requireEnv(name: string): string {
    const value = process.env[name]?.trim();
    if (!value || value.length > 2048 || hasAsciiControl(value)) {
      throw providerConfigurationError();
    }
    return value;
  }

  private requireProviderEnabled(provider: EmailOAuthProviderName): void {
    const flag =
      provider === 'google'
        ? process.env.EMAIL_GOOGLE_ENABLED
        : process.env.EMAIL_MICROSOFT_ENABLED;
    if (flag?.trim() !== 'true') throw providerConfigurationError();
  }
}

function hasAsciiControl(value: string): boolean {
  return Array.from(value).some((character) => {
    const codePoint = character.codePointAt(0) ?? 0;
    return codePoint <= 31 || codePoint === 127;
  });
}

function providerConfigurationError(): ServiceUnavailableException {
  return new ServiceUnavailableException({
    code: 'EMAIL_OAUTH_PROVIDER_NOT_CONFIGURED',
    message: 'This email provider is not configured for this installation',
  });
}
