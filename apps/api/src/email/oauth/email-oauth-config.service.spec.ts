import { ServiceUnavailableException } from '@nestjs/common';
import { EmailOAuthConfigService } from './email-oauth-config.service';

describe('EmailOAuthConfigService', () => {
  const originalEnv = process.env;
  const service = new EmailOAuthConfigService();

  beforeEach(() => {
    process.env = {
      ...originalEnv,
      NODE_ENV: 'production',
      APP_URL: 'https://northwind.toplegen.com',
      EMAIL_GOOGLE_ENABLED: 'true',
      EMAIL_MICROSOFT_ENABLED: 'true',
      GOOGLE_CLIENT_ID: 'google-client',
      GOOGLE_CLIENT_SECRET: 'google-secret',
      GOOGLE_REDIRECT_URI: 'https://attacker.example/callback',
      MICROSOFT_CLIENT_ID: 'microsoft-client',
      MICROSOFT_CLIENT_SECRET: 'microsoft-secret',
      MICROSOFT_TENANT_ID: '11111111-1111-4111-8111-111111111111',
    };
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it('uses fixed Google endpoints and a deployment-derived callback', () => {
    expect(service.getProfile('google')).toMatchObject({
      issuer: 'https://accounts.google.com',
      authorizationEndpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
      tokenEndpoint: 'https://oauth2.googleapis.com/token',
      callbackUrl: 'https://northwind.toplegen.com/api/email/oauth/callback/google',
    });
    expect(service.getProfile('google').callbackUrl).not.toContain(
      'attacker.example',
    );
  });

  it('binds Google consent scopes to the requested mailbox capability', () => {
    const sendOnly = service.getProfile('google', 'send_only');
    const readSend = service.getProfile('google', 'read_send');

    expect(sendOnly.requestedCapability).toBe('send_only');
    expect(sendOnly.scopes).toContain(
      'https://www.googleapis.com/auth/gmail.send',
    );
    expect(sendOnly.scopes).not.toContain(
      'https://www.googleapis.com/auth/gmail.readonly',
    );
    expect(readSend.scopes).toContain(
      'https://www.googleapis.com/auth/gmail.readonly',
    );
  });

  it('pins Microsoft to one explicit installation tenant', () => {
    expect(service.getProfile('microsoft')).toMatchObject({
      providerTenantId: '11111111-1111-4111-8111-111111111111',
      issuer:
        'https://login.microsoftonline.com/11111111-1111-4111-8111-111111111111/v2.0',
      callbackUrl:
        'https://northwind.toplegen.com/api/email/oauth/callback/microsoft',
    });
  });

  it('uses least Microsoft scopes for personal and organization mailboxes', () => {
    const personal = service.getProfile('microsoft', 'read_send', 'personal');
    const shared = service.getProfile('microsoft', 'read_send', 'organization');
    const sharedSendOnly = service.getProfile(
      'microsoft',
      'send_only',
      'organization',
    );
    const personalSendOnly = service.getProfile(
      'microsoft',
      'send_only',
      'personal',
    );

    expect(personal.scopes).toEqual(
      expect.arrayContaining([
        'offline_access',
        'https://graph.microsoft.com/User.Read',
        'https://graph.microsoft.com/Mail.Send',
        'https://graph.microsoft.com/Mail.Read',
      ]),
    );
    expect(personal.scopes).not.toContain(
      'https://graph.microsoft.com/Mail.Send.Shared',
    );
    expect(shared.scopes).toEqual(
      expect.arrayContaining([
        'offline_access',
        'https://graph.microsoft.com/User.ReadBasic.All',
        'https://graph.microsoft.com/Mail.Send.Shared',
        'https://graph.microsoft.com/Mail.Read.Shared',
      ]),
    );
    expect(shared.scopes).not.toContain(
      'https://graph.microsoft.com/Mail.Send',
    );
    expect(shared.scopes).not.toContain(
      'https://graph.microsoft.com/User.Read',
    );
    expect(sharedSendOnly.scopes).not.toContain(
      'https://graph.microsoft.com/Mail.Read.Shared',
    );
    expect(sharedSendOnly.scopes).toContain(
      'https://graph.microsoft.com/Mail.ReadBasic.Shared',
    );
    expect(personalSendOnly.scopes).toContain(
      'https://graph.microsoft.com/Mail.ReadBasic',
    );
    expect(personalSendOnly.scopes).not.toContain(
      'https://graph.microsoft.com/Mail.Read',
    );
  });

  it('normalizes the configured Microsoft tenant before issuer binding', () => {
    process.env.MICROSOFT_TENANT_ID = 'AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE';

    expect(service.getProfile('microsoft')).toMatchObject({
      providerTenantId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
      issuer:
        'https://login.microsoftonline.com/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee/v2.0',
    });
  });

  it.each([
    ['an HTTP production origin', { APP_URL: 'http://northwind.toplegen.com' }],
    ['an origin with a path', { APP_URL: 'https://northwind.toplegen.com/app' }],
    ['missing provider credentials', { GOOGLE_CLIENT_SECRET: '' }],
    ['a non-specific Microsoft tenant', { MICROSOFT_TENANT_ID: 'common' }],
  ])('fails closed for %s', (_label, override) => {
    Object.assign(process.env, override);
    expect(() =>
      service.getProfile(
        'MICROSOFT_TENANT_ID' in override ? 'microsoft' : 'google',
      ),
    ).toThrow(ServiceUnavailableException);
  });

  it.each([
    ['google', 'EMAIL_GOOGLE_ENABLED'],
    ['microsoft', 'EMAIL_MICROSOFT_ENABLED'],
  ] as const)('fails closed when %s is not explicitly enabled', (provider, key) => {
    process.env[key] = 'false';

    expect(() => service.getProfile(provider)).toThrow(
      ServiceUnavailableException,
    );
    expect(service.availability()).toContainEqual(
      expect.objectContaining({
        provider,
        personal: false,
        organization: false,
      }),
    );
  });
});
