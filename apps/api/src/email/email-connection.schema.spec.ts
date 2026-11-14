import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const schemaPath = resolve(__dirname, '../../prisma/schema.prisma');
const migrationPath = resolve(
  __dirname,
  '../../prisma/migrations/20260718010000_email_connector_registry_expand/migration.sql',
);
const prismaServicePath = resolve(__dirname, '../database/prisma.service.ts');

describe('U19 email connector expand schema', () => {
  const schema = readFileSync(schemaPath, 'utf8');

  it('declares the provider-neutral connector, grant, vault, alias and checkpoint models', () => {
    for (const model of [
      'EmailConnector',
      'EmailConnectorAlias',
      'EmailConnectorGrant',
      'EmailConnectorCredential',
      'EmailSyncCheckpoint',
    ]) {
      expect(schema).toContain(`model ${model} {`);
    }
  });

  it('keeps legacy connection models during the expand phase', () => {
    expect(schema).toContain('model EmailConnection {');
    expect(schema).toContain('model SmtpImapConnection {');
    expect(schema).toContain('smtpPass');
    expect(schema).toContain('imapPass');
  });

  it('ships database constraints for ownership, grants, leases and immutable aliases', () => {
    const migration = readFileSync(migrationPath, 'utf8');

    expect(migration).toContain('email_connectors_owner_check');
    expect(migration).toContain('email_connector_grants_subject_check');
    expect(migration).toContain('email_connector_grants_capability_check');
    expect(migration).toContain('email_sync_checkpoints_lease_check');
    expect(migration).toContain('"credentialGeneration" INTEGER NOT NULL');
    expect(migration).toContain('email_connector_aliases_immutable');
    expect(migration).toContain('ON DELETE RESTRICT');
  });

  it('enforces tenant-scoped native identity and compatibility aliases', () => {
    const migration = readFileSync(migrationPath, 'utf8');

    expect(migration).toContain('email_connectors_native_identity_key');
    expect(migration).toContain('email_connector_aliases_tenant_alias_key');
    expect(migration).toContain('email_connector_grants_tenant_user_key');
    expect(migration).toContain('email_connector_grants_tenant_role_key');
    expect(migration).toContain('email_sync_checkpoints_tenant_folder_key');
  });

  it('registers every new model with the global tenant guard', () => {
    const prismaService = readFileSync(prismaServicePath, 'utf8');

    for (const model of [
      'EmailConnector',
      'EmailConnectorAlias',
      'EmailConnectorGrant',
      'EmailConnectorCredential',
      'EmailSyncCheckpoint',
    ]) {
      expect(prismaService).toContain(`'${model}'`);
    }
  });
});
