import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const migration = readFileSync(
  resolve(
    __dirname,
    '../../prisma/migrations/20260719010000_email_security_cutover/migration.sql',
  ),
  'utf8',
);
const emailModule = readFileSync(resolve(__dirname, 'email.module.ts'), 'utf8');
const outboundGateway = readFileSync(
  resolve(__dirname, 'outbound-email-gateway.service.ts'),
  'utf8',
);
const emailController = readFileSync(
  resolve(__dirname, 'email.controller.ts'),
  'utf8',
);

describe('U25 email security cutover migration', () => {
  it('is one forward-only transaction with an installation restore fence', () => {
    expect(migration).toMatch(/^BEGIN;/m);
    expect(migration).toMatch(/COMMIT;\s*$/);
    expect(migration).toContain('CREATE TABLE "email_security_state"');
    expect(migration).toContain('"restoreGeneration" BIGINT NOT NULL');
    expect(migration).toContain('EMAIL_SECURITY_V1');
    expect(migration).toContain('tenants_initialize_email_security_state');
    expect(migration).toMatch(
      /DROP CONSTRAINT "email_oauth_authorizations_target_check"[\s\S]*ADD CONSTRAINT "email_oauth_authorizations_target_check"[\s\S]*"targetCredentialGeneration" = 0[\s\S]*"targetLifecycleGeneration" = 0/,
    );
  });

  it('stages immutable aliases before disabling and scrubbing every legacy credential', () => {
    expect(migration).toContain('LEGACY_GMAIL_ID');
    expect(migration).toContain('LEGACY_SMTP_USER');
    expect(migration).toContain('LEGACY_SMTP_IMAP_USER');
    expect(migration).toContain('LEGACY_ALIAS_CUTOVER_BLOCKED');
    expect(migration).toMatch(/UPDATE "email_connections"[\s\S]*"refreshToken" = NULL/);
    expect(migration).toMatch(/UPDATE "smtp_imap_connections"[\s\S]*"smtpPass" = NULL[\s\S]*"imapPass" = NULL/);
    expect(migration).toContain("'REAUTH_REQUIRED'");
  });

  it('prevents legacy readers from writing usable credentials after the boundary', () => {
    expect(migration).toContain('prevent_legacy_email_credentials');
    expect(migration).toContain('legacy email credential writes are disabled');
    expect(emailModule).not.toContain("from './smtp-imap.service'");
    expect(emailModule).not.toMatch(/\bSmtpImapService\b/);
    expect(emailModule).not.toContain("from './email.service'");
    expect(emailModule).not.toMatch(/\bEmailService\b/);
    expect(emailController).not.toContain("from './email.service'");
    expect(emailController).not.toMatch(/\bEmailService\b/);
    expect(emailController).not.toMatch(/@Get\('connection'\)/);
    expect(emailController).not.toMatch(/@Post\('fetch'\)/);
    expect(outboundGateway).not.toMatch(/prisma\.emailConnection\b/);
    expect(outboundGateway).not.toMatch(/prisma\.smtpImapConnection\b/);
    expect(outboundGateway).toContain('EMAIL_LEGACY_REAUTH_REQUIRED');
  });

  it('adds a bounded generation-fenced provider revocation queue', () => {
    expect(migration).toContain('"revocationAttemptCount"');
    expect(migration).toContain('"revocationNextAttemptAt"');
    expect(migration).toContain('"revocationExpiresAt"');
    expect(migration).toContain('email_connectors_revocation_due_idx');
  });
});
