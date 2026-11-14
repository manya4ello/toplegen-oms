import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const schema = readFileSync(
  join(__dirname, '../../prisma/schema.prisma'),
  'utf8',
);
const migration = readFileSync(
  join(
    __dirname,
    '../../prisma/migrations/20260907140000_inventory_tracking_identity/migration.sql',
  ),
  'utf8',
);
const allocationMigration = readFileSync(
  join(
    __dirname,
    '../../prisma/migrations/20260908100000_inventory_allocation_identity/migration.sql',
  ),
  'utf8',
);

describe('FEAT-041 inventory tracking migration contract', () => {
  it.each(['lim_tenant_product_batch_idx', 'lim_tenant_serial_idx'])(
    'uses the same stable index name in Prisma and SQL: %s',
    (name) => {
      // A hand-written migration whose index names differ from the ones Prisma
      // would generate reports as drift on the next `migrate diff`, and the
      // release aborts before the API starts. Pinning the name in both places
      // is what keeps the two readings identical.
      expect(name.length).toBeLessThanOrEqual(63);
      expect(schema).toContain(`map: "${name}"`);
      expect(migration).toContain(`CREATE INDEX "${name}"`);
    },
  );

  it.each([
    ['catalog_products', 'tracksSerial'],
    ['catalog_products', 'tracksBatch'],
    ['log_inventory_movements', 'serialNumber'],
    ['log_inventory_movements', 'batchNumber'],
  ])('adds %s.%s in the migration as well as the schema', (table, column) => {
    expect(migration).toContain(`ALTER TABLE "${table}" ADD COLUMN "${column}"`);
    expect(schema).toContain(column);
  });

  it('leaves existing stock without an invented identity', () => {
    // The movement columns are nullable and carry no backfill: a unit received
    // before this shipped has no batch, and writing one in would be a
    // fabricated record in an append-only ledger.
    expect(migration).toContain(
      'ALTER TABLE "log_inventory_movements" ADD COLUMN "serialNumber" TEXT;',
    );
    expect(migration).toContain(
      'ALTER TABLE "log_inventory_movements" ADD COLUMN "batchNumber" TEXT;',
    );
    expect(migration).not.toMatch(/UPDATE\s+"log_inventory_movements"/i);
  });

  it('turns tracking off for every product that already exists', () => {
    // A product cannot become tracked by a migration: nothing on hand would
    // have an identity to satisfy the rule.
    for (const column of ['tracksSerial', 'tracksBatch']) {
      expect(migration).toContain(
        `ALTER TABLE "catalog_products" ADD COLUMN "${column}" BOOLEAN NOT NULL DEFAULT false;`,
      );
    }
  });

  it('scopes both new indexes by tenant first', () => {
    for (const line of migration.split('\n')) {
      if (!line.startsWith('CREATE INDEX')) continue;
      expect(line).toMatch(/\(\s*"tenantId"/);
    }
  });
});

describe('FEAT-041 U4 allocation identity migration contract', () => {
  it.each(['lia_tenant_product_batch_idx', 'lia_tenant_serial_idx'])(
    'uses the same stable index name in Prisma and SQL: %s',
    (name) => {
      expect(name.length).toBeLessThanOrEqual(63);
      expect(schema).toContain(`map: "${name}"`);
      expect(allocationMigration).toContain(`CREATE INDEX "${name}"`);
    },
  );

  it.each(['serialNumber', 'batchNumber'])(
    'adds log_inventory_allocations.%s',
    (column) => {
      expect(allocationMigration).toContain(
        `ALTER TABLE "log_inventory_allocations" ADD COLUMN "${column}" TEXT;`,
      );
    },
  );

  it('leaves reservations made before this without an invented identity', () => {
    expect(allocationMigration).not.toMatch(/UPDATE\s+"log_inventory_allocations"/i);
  });

  it('scopes both new indexes by tenant first', () => {
    for (const line of allocationMigration.split('\n')) {
      if (!line.startsWith('CREATE INDEX')) continue;
      expect(line).toMatch(/\(\s*"tenantId"/);
    }
  });
});
