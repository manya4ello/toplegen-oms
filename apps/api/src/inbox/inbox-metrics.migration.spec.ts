import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const schema = readFileSync(
  join(__dirname, '../../prisma/schema.prisma'),
  'utf8',
);
const migration = readFileSync(
  join(
    __dirname,
    '../../prisma/migrations/20260827020000_inbox_thread_read_state/migration.sql',
  ),
  'utf8',
);

describe('BUG-186 Inbox read-state and backlog migration contract', () => {
  it('uses tenant-consistent composite foreign keys', () => {
    expect(schema).toContain('map: "inbox_reads_thread_fkey"');
    expect(schema).toContain('map: "inbox_reads_user_fkey"');
    expect(migration).toContain(
      'ADD CONSTRAINT "inbox_reads_thread_fkey"',
    );
    expect(migration).toContain('ADD CONSTRAINT "inbox_reads_user_fkey"');
    expect(migration).toContain(
      'FOREIGN KEY ("tenantId", "threadId") REFERENCES "sales_intake_threads"("tenantId", "id")',
    );
    expect(migration).toContain(
      'FOREIGN KEY ("tenantId", "userId") REFERENCES "auth_users"("tenantId", "id")',
    );
  });

  it('establishes an idempotent cutover baseline without processing historical mail', () => {
    expect(migration).toContain(
      'ADD COLUMN "persistedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP',
    );
    expect(migration.indexOf('ADD COLUMN "persistedAt"')).toBeLessThan(
      migration.indexOf('INSERT INTO "inbox_thread_reads"'),
    );
    expect(migration).toContain('app_user."tenantId" = thread."tenantId"');
    expect(migration).toContain('app_user."isActive" = TRUE');
    expect(migration).toContain(
      'ON CONFLICT ("tenantId", "threadId", "userId") DO NOTHING',
    );
    expect(migration).not.toContain('historySyncState');
  });

  it('repairs only exact legacy inbox classifier failure tasks', () => {
    for (const predicate of [
      `capture."sourceType" = 'email'`,
      `capture."classificationStatus" = 'failed'`,
      `capture."classificationMethod" = 'inbox-ai-classifier'`,
      `capture."primaryEntityType" = 'inbox_thread'`,
      `task."processKey" = 'inbox'`,
      `task."title" = 'Inbox classification requires review'`,
      `task."nextAction" = 'Classify the inbox item manually and confirm its next operational step'`,
    ]) {
      expect(migration).toContain(predicate);
    }
    expect(migration).toContain('task."tenantId" = failure."tenantId"');
    expect(migration).toContain('task."id" = failure."taskId"');
  });
});
