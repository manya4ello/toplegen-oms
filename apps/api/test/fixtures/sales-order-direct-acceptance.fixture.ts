import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, readFileSync, realpathSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, resolve, sep } from 'node:path';
import { PrismaClient } from '@prisma/client';
import type { Prisma } from '@prisma/client';
import { cloneDefaultAuthRoles, hashPassword } from '../../src/auth/auth.seed';

const ownedFiles = [
  'apps/api/src/sales-orders/sales-order-direct-creation.pg.spec.ts',
  'apps/api/test/fixtures/sales-order-direct-acceptance.fixture.ts',
  'e2e/sales-order-direct-acceptance.pg.spec.ts',
];
export const directAcceptanceDigest = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
function required(name: string) { const value = process.env[name]; assert(value?.trim(), `${name} is required for BUG205 owned acceptance`); return value; }
function enabled() { assert.equal(process.env.BUG205_DIRECT_ACCEPTANCE, 'true', 'Explicit BUG205 opt-in required'); }

export function directAcceptanceTarget() {
  enabled();
  const url = required('E2E_DATABASE_URL');
  let parsed: URL;
  try { parsed = new URL(url); } catch { throw new Error('Invalid owned PostgreSQL target'); }
  assert(['postgres:', 'postgresql:'].includes(parsed.protocol));
  assert(['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname), 'Owned PostgreSQL must be loopback');
  assert.equal(decodeURIComponent(parsed.pathname.slice(1)), 'bug205_20261002');
  assert.equal(required('BUG205_OWNED_DATABASE_NAME'), 'bug205_20261002');
  return { url, target: `${parsed.hostname}:${parsed.port || '5432'}/bug205_20261002` };
}
function runtimeUrl(name: string) {
  const value = required(name), url = new URL(value);
  assert.equal(url.protocol, 'http:');
  assert.equal(url.hostname, '127.0.0.1', 'Runtime must normalize to owned loopback');
  assert(!url.username && !url.password && url.pathname === '/' && !url.search && !url.hash);
  if (name === 'E2E_API_URL') assert(!value.includes('127.0.0.1') && !value.includes('localhost'), 'Use connected-mode 127.1 alias');
  return url.origin;
}
export function directAcceptanceSourceIdentity() {
  const repo = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
  const candidate = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  return { candidate, sourceDigests: Object.fromEntries(ownedFiles.map((file) => [file, directAcceptanceDigest(readFileSync(resolve(repo, file)))])) };
}
function artifactIdentity() {
  const identity = directAcceptanceSourceIdentity();
  const repo = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
  const bytes = readFileSync(required('BUG205_ARTIFACT_RECEIPT'));
  const receipt = JSON.parse(bytes.toString()) as { candidate: string; node: string; apiMainSha256: string; webBuildId: string };
  assert.equal(receipt.candidate, identity.candidate);
  assert.match(receipt.node, /^v?20\./);
  assert.equal(receipt.apiMainSha256, directAcceptanceDigest(readFileSync(resolve(repo, 'apps/api/dist/main.js'))));
  assert.equal(receipt.webBuildId, readFileSync(resolve(repo, 'apps/web/.next/BUILD_ID'), 'utf8').trim());
  return { ...identity, artifactReceiptSha256: directAcceptanceDigest(bytes) };
}
export interface DirectAcceptanceManifest {
  version: 1;
  runId: string;
  candidate: string;
  sourceDigests: Record<string, string>;
  artifactReceiptSha256: string;
  pgReceiptSha256: string;
  databaseTarget: string;
  apiUrl: string;
  webUrl: string;
  storageRoot: string;
  tenant: { id: string; slug: string; name: string };
  customers: Array<{ id: string; name: string }>;
  users: Array<{ id: string; login: string; displayName: string; role: 'sales_manager' | 'purchaser'; password: string }>;
  foreignCustomerId: string;
  foreignTenantIds: string[];
}
function storageRoot() {
  const root = resolve(required('BUG205_STORAGE_ROOT'));
  assert.equal(basename(root), 'bug205-storage');
  assert.equal(resolve(required('UPLOADS_DIR')), root);
  assert.equal(resolve(required('STORAGE_LOCAL_ROOT')), root);
  assert.equal(realpathSync(root), root, 'Storage root must exist without symlink redirects');
  return root;
}
function privatePath() {
  const path = resolve(required('BUG205_MANIFEST'));
  assert.equal(realpathSync(dirname(path)), dirname(path));
  assert.equal(dirname(path), dirname(storageRoot()), 'Manifest must be in root-owned scratch directory');
  return path;
}
function savePrivate(path: string, manifest: DirectAcceptanceManifest) {
  writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
  chmodSync(path, 0o600);
}
export function loadDirectAcceptanceManifest() {
  enabled();
  const path = privatePath();
  const selected = existsSync(path) ? path : `${path}.recovery`;
  assert(!lstatSync(selected).isSymbolicLink());
  if (process.platform !== 'win32') assert.equal(lstatSync(selected).mode & 0o777, 0o600, 'Manifest contains disposable passwords and must be private');
  const manifest = JSON.parse(readFileSync(selected, 'utf8')) as DirectAcceptanceManifest;
  assert.equal(manifest.version, 1);
  assert.match(manifest.runId, /^[0-9a-f-]{36}$/);
  assert.equal(manifest.tenant.slug, `bug205-${manifest.runId.slice(0, 20)}`);
  assert.equal(manifest.tenant.name, `BUG205 owned ${manifest.runId}`);
  for (const id of [manifest.tenant.id, ...manifest.customers.map((entry) => entry.id), ...manifest.users.map((entry) => entry.id), manifest.foreignCustomerId, ...manifest.foreignTenantIds]) assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  assert.equal(manifest.customers.length, 2);
  for (const [index, company] of manifest.customers.entries()) assert.equal(company.name, `BUG205 buyer ${index + 1} ${manifest.runId.slice(0, 8)}`);
  assert.deepEqual(manifest.users.map((user) => user.role), ['sales_manager', 'purchaser']);
  for (const user of manifest.users) {
    assert.equal(user.login, `bug205-${manifest.runId}-${user.role}@example.test`);
    assert.equal(user.displayName, `BUG205 ${user.role} ${manifest.runId.slice(0, 8)}`);
  }
  assert.equal(manifest.databaseTarget, directAcceptanceTarget().target);
  assert.equal(manifest.apiUrl, runtimeUrl('E2E_API_URL'));
  assert.equal(manifest.webUrl, runtimeUrl('E2E_BASE_URL'));
  assert.equal(manifest.storageRoot, storageRoot());
  const identity = artifactIdentity();
  assert.equal(manifest.candidate, identity.candidate);
  assert.deepEqual(manifest.sourceDigests, identity.sourceDigests);
  assert.equal(manifest.artifactReceiptSha256, identity.artifactReceiptSha256);
  assert.equal(manifest.pgReceiptSha256, directAcceptanceDigest(readFileSync(required('BUG205_PG_RECEIPT'))));
  return manifest;
}
export async function assertDirectAcceptanceOwnership(prisma: PrismaClient, manifest: DirectAcceptanceManifest, provisional = false) {
  const checked = loadDirectAcceptanceManifest();
  assert.deepEqual(manifest, checked);
  const [{ database }] = await prisma.$queryRaw<Array<{ database: string }>>`SELECT current_database() AS database`;
  assert.equal(database, 'bug205_20261002');
  const tenants = await prisma.tenant.findMany();
  assert(provisional ? tenants.length <= 1 : tenants.length === 1, 'Only the owned singleton organization is allowed');
  for (const tenant of tenants) {
    assert.equal(tenant.id, manifest.tenant.id);
    assert.equal(tenant.slug, manifest.tenant.slug);
    assert.equal(tenant.name, manifest.tenant.name);
    assert.equal(tenant.isTestTenant, true);
  }
  const users = await prisma.authUser.findMany({ where: { tenantId: manifest.tenant.id } });
  if (!provisional) assert.equal(users.length, 2);
  for (const user of users) {
    const expected = manifest.users.find((entry) => entry.id === user.id);
    assert(expected, 'Unknown user in owned fixture');
    assert.equal(user.login, expected.login);
    assert.deepEqual(user.rolesJson, [expected.role]);
    assert.deepEqual(user.permissionsJson, [], 'Fixture users must have no overrides');
  }
  const customers = await prisma.crmCompany.findMany({ where: { tenantId: manifest.tenant.id } });
  if (!provisional) assert.equal(customers.length, 2);
  for (const customer of customers) {
    assert(manifest.customers.some((entry) => entry.id === customer.id && entry.name === customer.displayName));
    assert.equal(customer.managerUserId, manifest.users[0]!.id);
  }
  assert.equal(await prisma.tenant.count({ where: { id: { in: manifest.foreignTenantIds } } }), 0);
  assert.equal(await prisma.crmCompany.count({ where: { id: manifest.foreignCustomerId } }), 0);
}
export async function directAcceptanceCounters(prisma: PrismaClient | Prisma.TransactionClient, manifest: DirectAcceptanceManifest) {
  const tables = await prisma.$queryRaw<Array<{ table_name: string }>>`SELECT table_name FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'tenantId' ORDER BY table_name`;
  const counters: Record<string, number> = {};
  for (const { table_name: table } of tables) {
    assert.match(table, /^[a-zA-Z0-9_]+$/);
    const [row] = await prisma.$queryRawUnsafe<Array<{ count: bigint }>>(`SELECT COUNT(*) AS count FROM "${table}" WHERE "tenantId"::text = $1`, manifest.tenant.id);
    counters[table] = Number(row!.count);
  }
  counters.tenants = await prisma.tenant.count({ where: { id: manifest.tenant.id } });
  counters.auth_login_attempts = await prisma.authLoginAttempt.count({ where: { OR: [{ userId: { in: manifest.users.map((user) => user.id) } }, { identifier: { in: manifest.users.map((user) => user.login.toLowerCase()) } }] } });
  const companies = manifest.customers.map((entry) => entry.id);
  counters.crm_company_roles = await prisma.crmCompanyRole.count({ where: { companyId: { in: companies } } });
  const path = resolve(manifest.storageRoot, 'attachments', manifest.tenant.id);
  counters.storage_files = existsSync(path) ? ownedStorageFiles(path).length : 0;
  return counters;
}
function ownedStorageFiles(path: string): string[] {
  assert.equal(realpathSync(path), resolve(path), 'Owned storage must not redirect through symlinks');
  return readdirSync(path, { withFileTypes: true }).flatMap((entry) => {
    const child = resolve(path, entry.name);
    assert(!lstatSync(child).isSymbolicLink(), 'Unknown symlink in fixture storage');
    return entry.isDirectory() ? ownedStorageFiles(child) : [child];
  });
}
/** Root must stop API/web before invoking this direct helper: do not invalidate live caches. */
export async function cleanupDirectAcceptanceFixture(prisma: PrismaClient, manifest: DirectAcceptanceManifest) {
  assert.equal(process.env.BUG205_RUNTIME_STOPPED, 'true', 'Root must stop both owned runtime groups first');
  await assertDirectAcceptanceOwnership(prisma, manifest, true);
  const tenantPath = resolve(manifest.storageRoot, 'attachments', manifest.tenant.id);
  assert(tenantPath.startsWith(`${manifest.storageRoot}${sep}attachments${sep}`));
  const attachments = await prisma.attachment.findMany({ where: { tenantId: manifest.tenant.id } });
  for (const attachment of attachments) if (attachment.storageKey) {
    const path = resolve(attachment.storageKey);
    assert(path.startsWith(`${tenantPath}${sep}sales_order${sep}${attachment.entityId}${sep}`));
    assert.equal(attachment.entityType, 'sales_order');
    assert.equal(await prisma.salesOrder.count({ where: { tenantId: manifest.tenant.id, id: attachment.entityId } }), 1);
  }
  if (existsSync(tenantPath)) { ownedStorageFiles(tenantPath); rmSync(tenantPath, { recursive: true, force: true }); }
  const tenantId = manifest.tenant.id;
  await prisma.$transaction(async (tx) => {
    // Only tables the draft-order/auth/startup graph owns; never a database drop.
    await tx.handoff.deleteMany({ where: { tenantId } });
    await tx.taskEvent.deleteMany({ where: { tenantId } });
    await tx.task.deleteMany({ where: { tenantId } });
    await tx.salesOrderDirectOperation.deleteMany({ where: { tenantId } });
    await tx.authAuditEvent.deleteMany({ where: { tenantId } });
    await tx.attachment.deleteMany({ where: { tenantId } });
    await tx.sysAlert.deleteMany({ where: { tenantId } });
    await tx.notificationLog.deleteMany({ where: { tenantId } });
    await tx.notificationRule.deleteMany({ where: { tenantId } });
    await tx.salesOrder.deleteMany({ where: { tenantId } });
    await tx.crmCompany.deleteMany({ where: { tenantId } });
    await tx.aiProviderRoute.deleteMany({ where: { tenantId } });
    await tx.aiProviderProfile.deleteMany({ where: { tenantId } });
    await tx.communicationPolicy.deleteMany({ where: { tenantId } });
    await tx.pricingRule.deleteMany({ where: { tenantId } });
    await tx.docDocumentTemplate.deleteMany({ where: { tenantId } });
    await tx.wikiDocument.deleteMany({ where: { tenantId } });
    await tx.wikiCollection.deleteMany({ where: { tenantId } });
    await tx.authLoginAttempt.deleteMany({ where: { OR: [{ userId: { in: manifest.users.map((user) => user.id) } }, { identifier: { in: manifest.users.map((user) => user.login.toLowerCase()) } }] } });
    await tx.authUser.deleteMany({ where: { tenantId } });
    await tx.authRole.deleteMany({ where: { tenantId } });
    await tx.userSavedView.deleteMany({ where: { tenantId } });
    await tx.aiInteractionLog.deleteMany({ where: { tenantId } });
    await tx.legalAcceptance.deleteMany({ where: { tenantId } });
    await tx.tenantLifecycleLog.deleteMany({ where: { tenantId } });
    await tx.systemSettings.deleteMany({ where: { tenantId } });
    await tx.emailSecurityState.deleteMany({ where: { tenantId } });
    const beforeTenantDelete = await directAcceptanceCounters(tx, manifest);
    assert(Object.entries(beforeTenantDelete).every(([key, count]) => key === 'tenants' || count === 0), 'Owned graph has unexpected rows; preserve manifest for recovery');
    await tx.tenant.deleteMany({ where: { id: tenantId } });
  }, { timeout: 30_000 });
  const counters = await directAcceptanceCounters(prisma, manifest);
  assert(Object.values(counters).every((count) => count === 0), 'Owned zero-residue assertion failed');
  return counters;
}
export async function prepareDirectAcceptanceFixture() {
  enabled();
  const target = directAcceptanceTarget(), identity = artifactIdentity(), root = storageRoot();
  const receiptBytes = readFileSync(required('BUG205_PG_RECEIPT'));
  const pg = JSON.parse(receiptBytes.toString()) as { version: number; status: string; candidate: string; sourceDigests: Record<string, string>; databaseTarget: string; foreignCustomerId: string; tenantIds: string[]; cleanup: Record<string, number> };
  assert.equal(pg.version, 1); assert.equal(pg.status, 'cleaned'); assert.equal(pg.databaseTarget, target.target);
  assert.equal(pg.candidate, identity.candidate); assert.deepEqual(pg.sourceDigests, identity.sourceDigests);
  assert(Object.values(pg.cleanup).every((count) => count === 0));
  const runId = randomUUID();
  const manifest: DirectAcceptanceManifest = {
    version: 1, runId, ...identity, pgReceiptSha256: directAcceptanceDigest(receiptBytes), databaseTarget: target.target,
    apiUrl: runtimeUrl('E2E_API_URL'), webUrl: runtimeUrl('E2E_BASE_URL'), storageRoot: root,
    tenant: { id: randomUUID(), slug: `bug205-${runId.slice(0, 20)}`, name: `BUG205 owned ${runId}` },
    customers: [0, 1].map((index) => ({ id: randomUUID(), name: `BUG205 buyer ${index + 1} ${runId.slice(0, 8)}` })),
    users: (['sales_manager', 'purchaser'] as const).map((role) => ({ id: randomUUID(), role, login: `bug205-${runId}-${role}@example.test`, displayName: `BUG205 ${role} ${runId.slice(0, 8)}`, password: `Owned-205-${randomUUID()}!` })),
    foreignCustomerId: pg.foreignCustomerId, foreignTenantIds: pg.tenantIds,
  };
  const prisma = new PrismaClient({ datasources: { db: { url: target.url } } });
  try {
    const [{ database }] = await prisma.$queryRaw<Array<{ database: string }>>`SELECT current_database() AS database`;
    assert.equal(database, 'bug205_20261002');
    assert.equal(await prisma.tenant.count(), 0); assert.equal(await prisma.authUser.count(), 0); assert.equal(await prisma.authRole.count(), 0);
    assert(!existsSync(privatePath()) && !existsSync(`${privatePath()}.recovery`), 'Existing private checkpoint must be recovered before a new preparation');
    savePrivate(`${privatePath()}.recovery`, manifest);
    savePrivate(privatePath(), manifest); // Both protected checkpoints precede the first database write.
    await prisma.tenant.create({ data: { ...manifest.tenant, isTestTenant: true, onboardingCompleted: true, plan: 'self_hosted', status: 'active', defaultLocale: 'en', defaultCurrency: 'USD', trialEndsAt: new Date(0) } });
    for (const role of cloneDefaultAuthRoles()) await prisma.authRole.create({ data: { tenantId: manifest.tenant.id, code: role.code, displayName: role.displayName, description: role.description, isSystem: role.isSystem, permissionsJson: role.permissions } });
    for (const user of manifest.users) await prisma.authUser.create({ data: { id: user.id, tenantId: manifest.tenant.id, login: user.login, displayName: user.displayName, passwordHash: hashPassword(user.password), rolesJson: [user.role], permissionsJson: [], languageCode: 'en', isActive: true } });
    for (const company of manifest.customers) await prisma.crmCompany.create({ data: { id: company.id, tenantId: manifest.tenant.id, legalName: company.name, displayName: company.name, managerUserId: manifest.users[0]!.id, roles: { create: { roleType: 'customer' } } } });
    await assertDirectAcceptanceOwnership(prisma, manifest);
    return manifest;
  } finally {
    // Both durable checkpoints are compensation input, including partial seed
    // and absent-tenant states. Root owns stopped-runtime cleanup on failure.
    await prisma.$disconnect();
  }
}
async function cli() {
  if (process.argv.includes('--prepare')) {
    const manifest = await prepareDirectAcceptanceFixture();
    console.log(JSON.stringify({ prepared: true, runId: manifest.runId, tenant: manifest.tenant, users: manifest.users.length, customers: manifest.customers.length }));
  } else {
    const manifest = loadDirectAcceptanceManifest();
    const prisma = new PrismaClient({ datasources: { db: { url: directAcceptanceTarget().url } } });
    try {
      const counters = process.argv.includes('--cleanup') ? await cleanupDirectAcceptanceFixture(prisma, manifest) : (await assertDirectAcceptanceOwnership(prisma, manifest, true), await directAcceptanceCounters(prisma, manifest));
      console.log(JSON.stringify({ runId: manifest.runId, cleanup: process.argv.includes('--cleanup'), counters }));
    } finally { await prisma.$disconnect(); }
  }
}
if (require.main === module && process.argv.some((arg) => ['--prepare', '--cleanup', '--counters'].includes(arg))) cli().catch(() => { console.error('BUG205 fixture CLI failed; preserve private checkpoints and inspect the owned target.'); process.exitCode = 1; });
