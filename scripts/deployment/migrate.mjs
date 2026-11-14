#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const BASELINE_MIGRATION = '20260405000000_baseline';
export const FIRST_TRACKED_MIGRATION = '20260406000000_add_qb_id_fields';
export const DEMAND_SOURCING_MIGRATION =
  '20260715040000_sales_order_demand_sourcing';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repositoryRoot = resolve(scriptDir, '../..');
const apiDir = resolve(repositoryRoot, 'apps/api');
const migrationsDir = resolve(apiDir, 'prisma/migrations');
const requireFromApi = createRequire(resolve(apiDir, 'package.json'));

export function migrationDirectories(directory = migrationsDir) {
  return readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

export function classifyDatabaseState(state) {
  if (state.hasMigrationTable) return 'managed';
  if (!state.hasAnyProductTable) return 'fresh';
  if (state.hasAllCoreTables) return 'legacy_unmanaged';
  return 'inconsistent';
}

export function prismaCommand(args) {
  return {
    executable: process.execPath,
    args: [requireFromApi.resolve('prisma/build/index.js'), ...args],
  };
}

function runPrisma(args, options = {}) {
  const command = prismaCommand(args);
  const result = spawnSync(command.executable, command.args, {
    cwd: apiDir,
    env: process.env,
    encoding: 'utf8',
    stdio: options.capture ? 'pipe' : 'inherit',
  });

  if (options.capture && result.stdout) process.stdout.write(result.stdout);
  if (options.capture && result.stderr) process.stderr.write(result.stderr);
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`Prisma command failed: prisma ${args.join(' ')}`);
  }
}

async function inspectDatabase(prisma) {
  const [catalog] = await prisma.$queryRawUnsafe(`
    SELECT
      to_regclass('public._prisma_migrations') IS NOT NULL AS "hasMigrationTable",
      to_regclass('public.auth_users') IS NOT NULL
        OR to_regclass('public.sales_orders') IS NOT NULL
        OR to_regclass('public.tenants') IS NOT NULL AS "hasAnyProductTable",
      to_regclass('public.auth_users') IS NOT NULL
        AND to_regclass('public.sales_orders') IS NOT NULL
        AND to_regclass('public.tenants') IS NOT NULL AS "hasAllCoreTables"
  `);

  const state = {
    hasMigrationTable: Boolean(catalog?.hasMigrationTable),
    hasAnyProductTable: Boolean(catalog?.hasAnyProductTable),
    hasAllCoreTables: Boolean(catalog?.hasAllCoreTables),
    migrations: [],
  };

  if (state.hasMigrationTable) {
    state.migrations = await prisma.$queryRawUnsafe(`
      SELECT "migration_name" AS "name",
             "finished_at" IS NOT NULL AS "finished",
             "rolled_back_at" IS NOT NULL AS "rolledBack"
      FROM "_prisma_migrations"
      ORDER BY "started_at" ASC
    `);
  }

  return state;
}

function assertManagedHistorySafe(state) {
  const failed = state.migrations.filter(
    (migration) => !migration.finished && !migration.rolledBack,
  );
  if (failed.length > 0) {
    throw new Error(
      `Refusing deployment: unresolved failed migration(s): ${failed.map((item) => item.name).join(', ')}`,
    );
  }

  if (!state.hasAllCoreTables) {
    throw new Error(
      'Refusing baseline adoption: migration history exists but one or more core tables are missing (auth_users, sales_orders, tenants).',
    );
  }
}

function assertSchemaMatches() {
  runPrisma([
    'migrate',
    'diff',
    '--from-schema-datasource',
    'prisma/schema.prisma',
    '--to-schema-datamodel',
    'prisma/schema.prisma',
    '--exit-code',
  ]);
}

async function assertDemandProvenanceUpgradeSafe(prisma) {
  const [catalog] = await prisma.$queryRawUnsafe(`
    SELECT to_regclass('public.proc_demand_group_items') IS NOT NULL
      AS "hasDemandGroupItems"
  `);
  if (!catalog?.hasDemandGroupItems) return;

  const duplicates = await prisma.$queryRawUnsafe(`
    WITH duplicate_provenance AS (
      SELECT
        "demandGroupId",
        "sourceType",
        "sourceId",
        COUNT(*)::int AS "duplicateCount"
      FROM "proc_demand_group_items"
      WHERE "sourceType" IS NOT NULL
        AND "sourceId" IS NOT NULL
      GROUP BY "demandGroupId", "sourceType", "sourceId"
      HAVING COUNT(*) > 1
    )
    SELECT
      "demandGroupId",
      "sourceType",
      "sourceId",
      "duplicateCount",
      COUNT(*) OVER()::int AS "duplicateTupleCount"
    FROM duplicate_provenance
    ORDER BY "duplicateCount" DESC, "demandGroupId", "sourceType", "sourceId"
    LIMIT 20
  `);
  if (duplicates.length === 0) return;

  const duplicateTupleCount = Number(
    duplicates[0]?.duplicateTupleCount ?? duplicates.length,
  );
  const examples = duplicates
    .map(
      (row) =>
        `demandGroupId=${row.demandGroupId}, sourceType=${row.sourceType}, sourceId=${row.sourceId}, rows=${row.duplicateCount}`,
    )
    .join('; ');
  throw new Error(
    `Refusing deployment before ${DEMAND_SOURCING_MIGRATION}: found ${duplicateTupleCount} duplicate provenance tuple(s) in proc_demand_group_items. ` +
      'The preflight changed no data or schema, and Prisma migration deploy has not started. ' +
      'Reconcile each customer/self-hosted row explicitly, or reset only disposable Delta data with operator approval, then rerun the release. ' +
      `Examples (up to 20): ${examples}`,
  );
}

export async function applyPendingMigrationsWithPreflight(
  prisma,
  applyPendingMigrations = () => runPrisma(['migrate', 'deploy']),
) {
  console.log('[migrate] Auditing existing demand-item provenance before pending migrations.');
  await assertDemandProvenanceUpgradeSafe(prisma);
  console.log('[migrate] Applying pending migrations.');
  await applyPendingMigrations();
}

async function main() {
  if (!process.env.DATABASE_URL?.trim()) {
    throw new Error('DATABASE_URL is required');
  }

  const { PrismaClient } = requireFromApi('@prisma/client');
  const prisma = new PrismaClient();

  try {
    const state = await inspectDatabase(prisma);
    const kind = classifyDatabaseState(state);

    if (kind === 'inconsistent') {
      throw new Error(
        'Refusing deployment: product tables exist without a complete core schema or Prisma migration history.',
      );
    }

    if (kind === 'legacy_unmanaged') {
      if (process.env.ADOPT_LEGACY_SCHEMA !== 'true') {
        throw new Error(
          'A legacy db-push schema was detected without migration history. Verify it and rerun once with ADOPT_LEGACY_SCHEMA=true.',
        );
      }
      if (process.env.ADOPT_LEGACY_DATA_MIGRATIONS_CONFIRMED !== 'true') {
        throw new Error(
          'Legacy schema adoption also requires ADOPT_LEGACY_DATA_MIGRATIONS_CONFIRMED=true after the historical data migrations are audited.',
        );
      }

      console.log('[migrate] Verifying legacy schema before one-time adoption.');
      assertSchemaMatches();
      for (const migration of migrationDirectories()) {
        console.log(`[migrate] Recording existing schema migration: ${migration}`);
        runPrisma(['migrate', 'resolve', '--applied', migration]);
      }
    }

    if (kind === 'managed') {
      assertManagedHistorySafe(state);
      const applied = new Set(
        state.migrations.filter((item) => item.finished).map((item) => item.name),
      );
      if (!applied.has(BASELINE_MIGRATION)) {
        if (!applied.has(FIRST_TRACKED_MIGRATION)) {
          throw new Error(
            `Refusing baseline adoption: expected applied migration ${FIRST_TRACKED_MIGRATION} was not found.`,
          );
        }
        console.log('[migrate] Adopting historical baseline for an existing managed database.');
        runPrisma(['migrate', 'resolve', '--applied', BASELINE_MIGRATION]);
      }
    }

    await applyPendingMigrationsWithPreflight(prisma);
    console.log('[migrate] Verifying database schema matches the Prisma contract.');
    assertSchemaMatches();
    console.log('[migrate] Migration and schema verification passed.');
  } finally {
    await prisma.$disconnect();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`[migrate] FAILED: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
