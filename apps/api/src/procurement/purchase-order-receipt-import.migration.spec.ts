import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const schema = readFileSync(
  join(__dirname, '../../prisma/schema.prisma'),
  'utf8',
);
const migration = readFileSync(
  join(
    __dirname,
    '../../prisma/migrations/20260827090000_purchase_order_receipt_import/migration.sql',
  ),
  'utf8',
);

describe('FEAT-133 purchase-order receipt import migration contract', () => {
  it.each([
    'pori_tenant_po_created_idx',
    'pori_tenant_actor_status_idx',
    'pori_tenant_content_hash_idx',
  ])('uses the same stable index name in Prisma and SQL: %s', (name) => {
    expect(name.length).toBeLessThanOrEqual(63);
    expect(schema).toContain(`map: "${name}"`);
    expect(migration).toContain(`CREATE INDEX "${name}"`);
  });
});

describe('BUG-230 retained receipt reversal evidence migration', () => {
  const reversalMigration = readFileSync(join(__dirname, '../../prisma/migrations/20261001090000_purchase_order_receipt_reversal/migration.sql'), 'utf8');
  it('retains sources with tenant ownership and one reversal per source', () => {
    expect(reversalMigration).toContain('FOREIGN KEY ("tenantId", "importId")');
    expect(reversalMigration).toContain('ON DELETE RESTRICT');
    expect(reversalMigration).toContain('CREATE UNIQUE INDEX "porr_tenant_import_key"');
    expect(schema).toContain('map: "porr_tenant_import_key"');
    expect(reversalMigration).not.toMatch(/(?:^|\n)\s*(?:UPDATE\s+"|DELETE\s+FROM)/i);
    expect(reversalMigration).toContain('ADD COLUMN "baselineJson" JSONB;');
    expect(reversalMigration).toContain('ADD COLUMN "applicationOrder" INTEGER;');
    expect(reversalMigration).toContain('CREATE UNIQUE INDEX "pori_tenant_po_application_order_key"');
    expect(schema).toContain('map: "pori_tenant_po_application_order_key"');
  });
});
