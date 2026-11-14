import { readFileSync } from 'node:fs';
import { join } from 'node:path';

describe('U20 email OAuth schema contract', () => {
  const migration = readFileSync(
    join(
      process.cwd(),
      'prisma',
      'migrations',
      '20260718020000_email_oauth_authorization_transaction',
      'migration.sql',
    ),
    'utf8',
  );

  it('adds a durable authorization epoch and provider authorizing subject', () => {
    expect(migration).toContain(
      '"authorizationEpoch" INTEGER NOT NULL DEFAULT 0',
    );
    expect(migration).toContain('auth_users_authorization_epoch_check');
    expect(migration).toContain('"providerSubject" TEXT NOT NULL DEFAULT');
  });

  it('binds durable state, session, actor, provider, intent, callback and connector generations', () => {
    for (const required of [
      '"stateHash" TEXT NOT NULL',
      '"sessionIdHash" TEXT NOT NULL',
      '"actorUserId" UUID NOT NULL',
      '"authorizationEpoch" INTEGER NOT NULL',
      '"provider" "EmailConnectorProvider" NOT NULL',
      '"ownership" "EmailConnectorOwnership" NOT NULL',
      '"returnContext" "EmailOAuthReturnContext" NOT NULL',
      '"callbackUrl" TEXT NOT NULL',
      '"targetCredentialGeneration" INTEGER NOT NULL',
      '"targetLifecycleGeneration" INTEGER NOT NULL',
      '"targetRestoreGeneration" BIGINT NOT NULL',
    ]) {
      expect(migration).toContain(required);
    }
  });

  it('enforces one lease shape and erases secret material in terminal states', () => {
    expect(migration).toContain('email_oauth_authorizations_lease_check');
    expect(migration).toContain(
      'email_oauth_authorizations_secret_lifecycle_check',
    );
    expect(migration).toContain('email_oauth_authorizations_pkce_check');
    expect(migration).toContain('num_nonnulls("leaseToken", "leaseExpiresAt")');
    expect(migration).toContain('"correlationHash" IS NULL');
    expect(migration).toContain('"pkceEnvelope" IS NULL');
    expect(migration).toContain('"nonceHash" IS NULL');
  });

  it('has tenant-scoped actor and connector foreign keys plus replay and cleanup indexes', () => {
    expect(migration).toContain('email_oauth_authorizations_actor_fkey');
    expect(migration).toContain(
      'email_oauth_authorizations_target_connector_fkey',
    );
    expect(migration).toContain('email_oauth_authorizations_state_hash_key');
    expect(migration).toContain('email_oauth_authorizations_expiry_idx');
    expect(migration).toContain('email_oauth_authorizations_lease_idx');
  });
});
