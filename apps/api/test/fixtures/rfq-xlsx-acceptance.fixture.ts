import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chmodSync, closeSync, existsSync, fsyncSync, lstatSync, openSync, readFileSync, realpathSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, relative, resolve, sep } from 'node:path';
import { HttpException } from '@nestjs/common';
import { PrismaClient, type Prisma } from '@prisma/client';
import ExcelJS from 'exceljs';
import { cloneDefaultAuthRoles, hashPassword } from '../../src/auth/auth.seed';
import { CURATED_AI_ROLE_TEMPLATES } from '../../src/ai/agent/ai-role-templates';
import type { AuthUser } from '../../src/auth/auth.types';
import { tenantSlugValidationError } from '../../src/common/tenant-slug';

const sources = ['apps/api/test/fixtures/rfq-xlsx-acceptance.fixture.ts', 'e2e/rfq-xlsx-acceptance.pg.spec.ts'];
const runtimeSources = ['apps/api/src/attachments/attachments.service.ts', 'apps/api/src/attachments/attachments.controller.ts', 'apps/api/src/rfqs/rfqs.service.ts', 'apps/api/src/rfqs/rfqs.controller.ts', 'apps/api/src/common/idempotency.service.ts', 'apps/api/src/database/prisma.service.ts', 'apps/api/src/database/tenant-guard.proxy.ts', 'apps/api/src/common/tenant-context.service.ts', 'apps/api/src/auth/auth.seed.ts', 'apps/api/src/auth/auth.service.ts', 'apps/web/src/app/app/rfqs/rfq-intake-form.tsx', 'apps/web/src/app/api/proxy/[...path]/route.ts'];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export const xlsxDigest = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
function required(name: string): string { const value = process.env[name]; assert(value?.trim(), `${name} is required for enabled BUG221 acceptance`); return value; }
function enabled() { assert.equal(process.env.BUG221_XLSX_ACCEPTANCE, 'true'); }

export function xlsxAcceptanceTarget() {
  enabled();
  const url = required('E2E_DATABASE_URL'), parsed = new URL(url);
  assert(['postgres:', 'postgresql:'].includes(parsed.protocol));
  assert(['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname), 'Disposable PostgreSQL must be loopback');
  const database = decodeURIComponent(parsed.pathname.slice(1));
  assert.match(database, /^bug221_[a-z0-9_]+$/);
  assert.equal(database, required('BUG221_OWNED_DATABASE_NAME'));
  return { url, target: `${parsed.hostname}:${parsed.port || '5432'}/${database}` };
}
function runtimeUrl(name: string) {
  const value = required(name), url = new URL(value);
  assert.equal(url.protocol, 'http:'); assert.equal(url.hostname, '127.0.0.1');
  assert(!url.username && !url.password && url.pathname === '/' && !url.search && !url.hash);
  if (name === 'E2E_API_URL') assert(!value.includes('localhost') && !value.includes('127.0.0.1'), 'Use connected-mode 127.1 alias to prevent Playwright starting its memory API');
  return url.origin;
}
function storageRoot() {
  const root = resolve(required('BUG221_STORAGE_ROOT'));
  assert.equal(basename(root), 'bug221-storage'); assert.equal(realpathSync(root), root);
  assert.equal(resolve(required('UPLOADS_DIR')), root); assert.equal(resolve(required('STORAGE_LOCAL_ROOT')), root);
  return root;
}
function privatePath() {
  const path = resolve(required('BUG221_MANIFEST'));
  assert.equal(realpathSync(dirname(path)), dirname(path));
  assert.equal(dirname(path), dirname(storageRoot()));
  return path;
}
function identity() {
  const repo = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
  const candidate = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const sourceDigests = Object.fromEntries(sources.map((file) => [file, xlsxDigest(readFileSync(resolve(repo, file)))]));
  const bytes = readFileSync(required('BUG221_ARTIFACT_RECEIPT'));
  const receipt = JSON.parse(bytes.toString()) as { candidate: string; node: string; apiMainSha256: string; apiDistTreeSha256: string; apiDistFiles: number; webBuildId: string; webStandaloneServerSha256: string; sourceDigests: Record<string, string>; runtimeSourceDigests: Record<string, string> };
  assert.equal(receipt.candidate, candidate); assert.deepEqual(receipt.sourceDigests, sourceDigests);
  assert.match(receipt.node, /^v?20\./); assert.match(process.version, /^v20\./);
  assert.equal(receipt.apiMainSha256, xlsxDigest(readFileSync(resolve(repo, 'apps/api/dist/main.js'))));
  const distRoot = resolve(repo, 'apps/api/dist');
  const distFiles = files(distRoot);
  assert.equal(receipt.apiDistFiles, distFiles.length);
  assert.equal(receipt.apiDistTreeSha256, xlsxDigest(JSON.stringify(distFiles.map((path) => [relative(repo, path).split(sep).join('/'), xlsxDigest(readFileSync(path))]))));
  assert.equal(receipt.webBuildId, readFileSync(resolve(repo, 'apps/web/.next/BUILD_ID'), 'utf8').trim());
  assert.equal(receipt.webStandaloneServerSha256, xlsxDigest(readFileSync(resolve(repo, 'apps/web/.next/standalone/apps/web/server.js'))));
  assert.deepEqual(receipt.runtimeSourceDigests, Object.fromEntries(runtimeSources.map((file) => [file, xlsxDigest(readFileSync(resolve(repo, file)))])));
  return { candidate, sourceDigests, artifactReceiptSha256: xlsxDigest(bytes) };
}
type OwnedTenant = { id: string; slug: string; name: string };
export interface XlsxAcceptanceManifest {
  version: 1; runId: string; candidate: string; sourceDigests: Record<string, string>; artifactReceiptSha256: string;
  databaseTarget: string; apiUrl: string; webUrl: string; storageRoot: string;
  tenant: OwnedTenant; foreignTenant: OwnedTenant; foreignRfqId: string; unknownRfqId: string;
  company: { id: string; name: string }; contact: { id: string; name: string }; product: { id: string; name: string };
  users: Array<{ id: string; login: string; displayName: string; role: 'sales_manager' | 'accountant'; password: string }>;
  baseline: Record<string, number>; migrationPresetFingerprint: string; phase: 'checkpoint' | 'seeded' | 'singleton' | 'cleaned';
  preboot?: { kind: 'foreign-live-parent-service-pg'; refusals: Array<{ status: number; message: string }>; before: unknown; after: unknown; foreignCleanup: Record<string, number> };
  cleanupFiles?: string[];
}
function durable(path: string, value: unknown, exclusive = false) {
  assert(!existsSync(path) || !lstatSync(path).isSymbolicLink());
  const bytes = `${JSON.stringify(value, null, 2)}\n`;
  if (exclusive) {
    const fd = openSync(path, 'wx', 0o600);
    try { writeFileSync(fd, bytes); fsyncSync(fd); } finally { closeSync(fd); }
  } else {
    const pending = `${path}.pending`;
    const fd = openSync(pending, 'wx', 0o600);
    try { writeFileSync(fd, bytes); fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(pending, path);
  }
  chmodSync(path, 0o600);
  const directory = openSync(dirname(path), 'r');
  try { fsyncSync(directory); } finally { closeSync(directory); }
}
export function writeXlsxEvidence(evidence: unknown) {
  const path = resolve(required('BUG221_EVIDENCE'));
  assert.equal(dirname(path), dirname(privatePath()));
  assert(![privatePath(), `${privatePath()}.recovery`].includes(path));
  durable(path, evidence);
}
export function loadXlsxAcceptanceManifest(): XlsxAcceptanceManifest {
  enabled();
  const path = existsSync(privatePath()) ? privatePath() : `${privatePath()}.recovery`;
  assert(!lstatSync(path).isSymbolicLink()); assert.equal(lstatSync(path).mode & 0o777, 0o600);
  const manifest = JSON.parse(readFileSync(path, 'utf8')) as XlsxAcceptanceManifest;
  assert.equal(manifest.version, 1); assert.match(manifest.runId, uuid);
  for (const [label, tenant] of [['owned', manifest.tenant], ['foreign', manifest.foreignTenant]] as const) {
    assert.match(tenant.id, uuid); assert.equal(tenant.slug, `bug221-${label}-${manifest.runId.slice(0, 15)}`);
    assert.equal(tenantSlugValidationError(tenant.slug), null);
    assert.equal(tenant.name, `BUG221 ${label} ${manifest.runId}`);
  }
  assert.notEqual(manifest.tenant.id, manifest.foreignTenant.id);
  for (const id of [manifest.foreignRfqId, manifest.unknownRfqId, manifest.company.id, manifest.contact.id, manifest.product.id, ...manifest.users.map((user) => user.id)]) assert.match(id, uuid);
  assert.equal(manifest.company.name, `BUG221 buyer ${manifest.runId.slice(0, 8)}`);
  assert.equal(manifest.contact.name, `BUG221 contact ${manifest.runId.slice(0, 8)}`);
  assert.equal(manifest.product.name, `BUG221 synthetic bearing ${manifest.runId.slice(0, 8)}`);
  assert.deepEqual(manifest.users.map((user) => user.role), ['sales_manager', 'accountant']);
  for (const user of manifest.users) {
    assert.equal(user.login, `bug221-${manifest.runId}-${user.role}@example.test`);
    assert.equal(user.displayName, `BUG221 ${user.role} ${manifest.runId.slice(0, 8)}`);
    assert(user.password?.length > 30);
  }
  assert.equal(manifest.databaseTarget, xlsxAcceptanceTarget().target);
  assert.equal(manifest.apiUrl, runtimeUrl('E2E_API_URL')); assert.equal(manifest.webUrl, runtimeUrl('E2E_BASE_URL')); assert.equal(manifest.storageRoot, storageRoot());
  const current = identity();
  assert.equal(manifest.candidate, current.candidate); assert.deepEqual(manifest.sourceDigests, current.sourceDigests);
  assert.equal(manifest.artifactReceiptSha256, current.artifactReceiptSha256);
  assert(Object.keys(manifest.baseline).length > 0 && Object.values(manifest.baseline).every((count) => Number.isSafeInteger(count) && count >= 0));
  assert.equal(manifest.baseline.ai_role_templates, 6);
  assert(Object.entries(manifest.baseline).every(([table, count]) => table === 'ai_role_templates' ? count === 6 : count === 0));
  assert.match(manifest.migrationPresetFingerprint, /^[0-9a-f]{32}$/);
  assert(['checkpoint', 'seeded', 'singleton', 'cleaned'].includes(manifest.phase));
  for (const path of manifest.cleanupFiles ?? []) assert([manifest.tenant.id, manifest.foreignTenant.id].some((tenantId) => resolve(path).startsWith(`${manifest.storageRoot}${sep}attachments${sep}${tenantId}${sep}rfq${sep}`)), 'Invalid cleanup ownership path');
  return manifest;
}
function files(path: string): string[] {
  if (!existsSync(path)) return [];
  assert.equal(realpathSync(path), resolve(path));
  return readdirSync(path, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)).flatMap((entry) => {
    const child = resolve(path, entry.name); assert(!lstatSync(child).isSymbolicLink());
    assert(entry.isFile() || entry.isDirectory(), 'Unknown storage object');
    return entry.isDirectory() ? files(child) : [child];
  });
}
async function databaseCounts(prisma: PrismaClient | Prisma.TransactionClient) {
  const tables = await prisma.$queryRaw<Array<{ table_name: string }>>`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name <> '_prisma_migrations' ORDER BY table_name`;
  const counts: Record<string, number> = {};
  for (const { table_name: table } of tables) {
    assert.match(table, /^[a-zA-Z0-9_]+$/);
    const [row] = await prisma.$queryRawUnsafe<Array<{ count: bigint }>>(`SELECT COUNT(*) AS count FROM "${table}"`);
    counts[table] = Number(row!.count);
  }
  return counts;
}
/** Pure preset data matches migration 20260715020000; no AI service/provider is activated. */
async function migrationPresetFingerprint(prisma: PrismaClient | Prisma.TransactionClient) {
  const rows = await prisma.aiRoleTemplate.findMany({ orderBy: { code: 'asc' } });
  assert.deepEqual(rows.map((row) => row.code), ['logistics_assistant', 'procurement_coordinator', 'receivables_controller', 'rfq_specialist', 'secretary', 'support_coordinator']);
  for (const row of rows) {
    const expected = CURATED_AI_ROLE_TEMPLATES.find((preset) => preset.code === row.code); assert(expected);
    assert.equal(expected.version, '1.0.0', 'This fixture preserves the exact original migration presets');
    const { createdAt, updatedAt, ...content } = row;
    assert(createdAt instanceof Date && updatedAt instanceof Date);
    assert.deepEqual(content, { code: expected.code, displayName: expected.displayName, description: expected.description, instructions: expected.instructions, allowedActionsJson: expected.allowedActions, requiredPermissions: expected.requiredPermissions, channelsJson: expected.channels, defaultAutonomy: expected.defaultAutonomy, capabilityNeedsJson: expected.capabilityNeeds, evaluationSuiteJson: expected.evaluationSuite, version: '1.0.0', isCurated: true });
  }
  // Include database-specific timestamps in custody, without hardcoding them.
  const [fingerprint] = await prisma.$queryRaw<Array<{ fingerprint: string }>>`SELECT md5(string_agg(row_to_json(t)::text, '|' ORDER BY t.code)) AS fingerprint FROM ai_role_templates t`;
  assert.match(fingerprint!.fingerprint, /^[0-9a-f]{32}$/);
  return fingerprint!.fingerprint;
}
export async function assertXlsxOwnership(prisma: PrismaClient, manifest: XlsxAcceptanceManifest, partial = false) {
  assert.deepEqual(manifest, loadXlsxAcceptanceManifest());
  const [{ database }] = await prisma.$queryRaw<Array<{ database: string }>>`SELECT current_database() AS database`;
  assert.equal(database, required('BUG221_OWNED_DATABASE_NAME'));
  assert.equal(await migrationPresetFingerprint(prisma), manifest.migrationPresetFingerprint, 'Canonical migration baseline changed; preserve checkpoints');
  const tenants = await prisma.tenant.findMany();
  if (!partial) { assert.equal(manifest.phase, 'singleton'); assert.equal(tenants.length, 1); }
  for (const tenant of tenants) {
    const expected = [manifest.tenant, manifest.foreignTenant].find((entry) => entry.id === tenant.id);
    assert(expected, 'Unknown tenant: preserve ownership checkpoints');
    assert.equal(tenant.slug, expected.slug); assert.equal(tenant.name, expected.name); assert.equal(tenant.isTestTenant, true);
    if (!partial) assert.equal(tenant.id, manifest.tenant.id);
  }
  for (const user of await prisma.authUser.findMany()) {
    const expected = manifest.users.find((entry) => entry.id === user.id);
    assert(expected && user.tenantId === manifest.tenant.id, 'Unknown user: preserve ownership checkpoints');
    assert.equal(user.login, expected.login); assert.deepEqual(user.rolesJson, [expected.role]); assert.deepEqual(user.permissionsJson, []);
  }
  for (const company of await prisma.crmCompany.findMany()) assert(company.id === manifest.company.id && company.tenantId === manifest.tenant.id && company.displayName === manifest.company.name);
  for (const contact of await prisma.crmContact.findMany()) assert(contact.id === manifest.contact.id && contact.companyId === manifest.company.id && contact.fullName === manifest.contact.name);
  for (const product of await prisma.catalogProduct.findMany()) assert(product.id === manifest.product.id && product.tenantId === manifest.tenant.id && product.defaultName === manifest.product.name);
  for (const role of await prisma.authRole.findMany()) {
    const expected = cloneDefaultAuthRoles().find((entry) => entry.code === role.code);
    assert(expected && role.tenantId === manifest.tenant.id && role.isSystem === expected.isSystem);
    assert.deepEqual(role.permissionsJson, expected.permissions, 'Only unchanged default roles are allowed');
  }
}
export async function syntheticXlsx(runId: string, changed = false) {
  const book = new ExcelJS.Workbook(); book.creator = 'Owned BUG221 synthetic fixture';
  book.created = new Date('2026-01-01T00:00:00Z'); book.modified = book.created;
  book.addWorksheet('RFQ').addRows([['Product', 'Quantity', 'Unit', 'Run'], ['Synthetic bearing BUG221', changed ? 13 : 12, 'pcs', runId]]);
  const buffer = Buffer.from(await book.xlsx.writeBuffer());
  return { name: `bug221-${runId}.xlsx`, mimeType: XLSX_MIME, buffer };
}
export async function verifyXlsxBytes(buffer: Buffer, runId: string, changed = false) {
  const workbook = new ExcelJS.Workbook(); await workbook.xlsx.load(buffer as Parameters<typeof workbook.xlsx.load>[0]);
  assert.equal(workbook.worksheets.length, 1); const sheet = workbook.getWorksheet('RFQ'); assert(sheet);
  assert.deepEqual([sheet.getCell('A1').value, sheet.getCell('B1').value, sheet.getCell('C1').value, sheet.getCell('D1').value], ['Product', 'Quantity', 'Unit', 'Run']);
  assert.deepEqual([sheet.getCell('A2').value, sheet.getCell('B2').value, sheet.getCell('C2').value, sheet.getCell('D2').value], ['Synthetic bearing BUG221', changed ? 13 : 12, 'pcs', runId]);
  return { sha256: xlsxDigest(buffer), size: buffer.length, worksheet: 'RFQ', rows: 2, quantity: changed ? 13 : 12 };
}
export async function xlsxSnapshot(prisma: PrismaClient, manifest: XlsxAcceptanceManifest) {
  const tenantIds = [manifest.tenant.id, manifest.foreignTenant.id];
  const [rfqs, captures, tasks, attachments, tenants, operations] = await Promise.all([
    prisma.salesRfq.findMany({ where: { tenantId: { in: tenantIds } }, include: { lines: true }, orderBy: { id: 'asc' } }),
    prisma.captureRecord.findMany({ where: { tenantId: { in: tenantIds } }, orderBy: { id: 'asc' } }),
    prisma.task.findMany({ where: { tenantId: { in: tenantIds } }, orderBy: { id: 'asc' } }),
    prisma.attachment.findMany({ where: { tenantId: { in: tenantIds } }, orderBy: { id: 'asc' } }),
    prisma.tenant.findMany({ where: { id: { in: tenantIds } }, select: { id: true, storageUsedBytes: true }, orderBy: { id: 'asc' } }),
    prisma.apiIdempotencyKey.findMany({ where: { tenantId: { in: tenantIds } }, select: { id: true, userId: true, keyHash: true, path: true, statusCode: true }, orderBy: { id: 'asc' } }),
  ]);
  const graphCounters = await databaseCounts(prisma);
  // Login/session audit timestamps can change during normal browser auth. All
  // domain tables, including non-tenant children and startup rows, remain in
  // the counter oracle. Cleanup still checks these two auth tables as well.
  delete graphCounters.auth_audit_events; delete graphCounters.auth_login_attempts;
  return JSON.parse(JSON.stringify({ rfqs, captures, tasks, attachments, tenants, operations, graphCounters, files: files(manifest.storageRoot).map((path) => ({ path, size: readFileSync(path).length, sha256: xlsxDigest(readFileSync(path)) })) }, (_key, value) => typeof value === 'bigint' ? value.toString() : value)) as { rfqs: typeof rfqs; captures: typeof captures; tasks: typeof tasks; attachments: typeof attachments; tenants: Array<{ id: string; storageUsedBytes: string }>; operations: typeof operations; graphCounters: Record<string, number>; files: Array<{ path: string; size: number; sha256: string }> };
}
export async function readbackXlsxAttachment(prisma: PrismaClient, manifest: XlsxAcceptanceManifest, attachmentId: string) {
  const row = await prisma.attachment.findFirstOrThrow({ where: { id: attachmentId, tenantId: manifest.tenant.id } });
  assert.equal(row.entityType, 'rfq'); assert.equal(row.uploadState, 'ready'); assert(row.storageKey);
  const path = resolve(row.storageKey); assert(path.startsWith(`${manifest.storageRoot}${sep}attachments${sep}${manifest.tenant.id}${sep}rfq${sep}${row.entityId}${sep}`));
  assert.equal(realpathSync(path), path); const bytes = readFileSync(path);
  assert.equal(bytes.length, row.fileSize); assert.equal(xlsxDigest(bytes), row.contentHash);
  return { id: row.id, parentId: row.entityId, fileName: row.fileName, ...await verifyXlsxBytes(bytes, manifest.runId) };
}
export async function prepareXlsxAcceptanceFixture() {
  const target = xlsxAcceptanceTarget(), bound = identity(), root = storageRoot();
  assert(!existsSync(privatePath()) && !existsSync(`${privatePath()}.recovery`) && !existsSync(`${privatePath()}.pending`), 'Recover previous ownership checkpoint first');
  assert.equal(files(root).length, 0, 'Preparation needs empty owned storage');
  const prisma = new PrismaClient({ datasources: { db: { url: target.url } } });
  try {
    const [{ database }] = await prisma.$queryRaw<Array<{ database: string }>>`SELECT current_database() AS database`;
    assert.equal(database, required('BUG221_OWNED_DATABASE_NAME'));
    const baseline = await databaseCounts(prisma);
    assert.equal(baseline.ai_role_templates, 6);
    assert(Object.entries(baseline).every(([table, count]) => table === 'ai_role_templates' ? count === 6 : count === 0), 'Preparation permits only six canonical migration presets; every domain/startup table must be empty');
    const presetFingerprint = await migrationPresetFingerprint(prisma);
    const runId = randomUUID();
    const manifest: XlsxAcceptanceManifest = {
      version: 1, runId, ...bound, databaseTarget: target.target, apiUrl: runtimeUrl('E2E_API_URL'), webUrl: runtimeUrl('E2E_BASE_URL'), storageRoot: root,
      tenant: { id: randomUUID(), slug: `bug221-owned-${runId.slice(0, 15)}`, name: `BUG221 owned ${runId}` },
      foreignTenant: { id: randomUUID(), slug: `bug221-foreign-${runId.slice(0, 15)}`, name: `BUG221 foreign ${runId}` },
      foreignRfqId: randomUUID(), unknownRfqId: randomUUID(),
      company: { id: randomUUID(), name: `BUG221 buyer ${runId.slice(0, 8)}` }, contact: { id: randomUUID(), name: `BUG221 contact ${runId.slice(0, 8)}` }, product: { id: randomUUID(), name: `BUG221 synthetic bearing ${runId.slice(0, 8)}` },
      users: (['sales_manager', 'accountant'] as const).map((role) => ({ id: randomUUID(), role, login: `bug221-${runId}-${role}@example.test`, displayName: `BUG221 ${role} ${runId.slice(0, 8)}`, password: `Owned-221-${randomUUID()}!` })), baseline, migrationPresetFingerprint: presetFingerprint, phase: 'checkpoint',
    };
    for (const tenant of [manifest.tenant, manifest.foreignTenant]) assert.equal(tenantSlugValidationError(tenant.slug), null, 'Fixture slug must satisfy the supported deployment contract before writes');
    durable(`${privatePath()}.recovery`, manifest, true); durable(privatePath(), manifest, true);
    if (process.env.BUG221_INTERRUPT_AFTER_CHECKPOINT === 'true') throw new Error('Intentional S8 interruption after durable checkpoint');
    for (const tenant of [manifest.tenant, manifest.foreignTenant]) {
      await prisma.tenant.create({ data: { ...tenant, isTestTenant: true, onboardingCompleted: true, plan: 'self_hosted', status: 'active', defaultLocale: 'en', defaultCurrency: 'USD', trialEndsAt: new Date(0) } });
      if (tenant.id === manifest.tenant.id && process.env.BUG221_INTERRUPT_AFTER_TENANT === 'true') throw new Error('Intentional S8 partial seed interruption');
    }
    for (const role of cloneDefaultAuthRoles()) await prisma.authRole.create({ data: { tenantId: manifest.tenant.id, code: role.code, displayName: role.displayName, description: role.description, isSystem: role.isSystem, permissionsJson: role.permissions } });
    for (const user of manifest.users) await prisma.authUser.create({ data: { id: user.id, tenantId: manifest.tenant.id, login: user.login, displayName: user.displayName, passwordHash: hashPassword(user.password), rolesJson: [user.role], permissionsJson: [], languageCode: 'en', isActive: true } });
    await prisma.crmCompany.create({ data: { id: manifest.company.id, tenantId: manifest.tenant.id, legalName: manifest.company.name, displayName: manifest.company.name, managerUserId: manifest.users[0]!.id, roles: { create: { roleType: 'customer' } } } });
    await prisma.crmContact.create({ data: { id: manifest.contact.id, companyId: manifest.company.id, fullName: manifest.contact.name, isPrimary: true } });
    await prisma.catalogProduct.create({ data: { id: manifest.product.id, tenantId: manifest.tenant.id, internalCode: `BUG221-${runId}`, defaultName: manifest.product.name, baseUomCode: 'pcs' } });
    await prisma.salesRfq.create({ data: { id: manifest.foreignRfqId, tenantId: manifest.foreignTenant.id, rfqNo: `RFQ-FOREIGN-${runId}`, requesterCompanyName: 'Synthetic foreign parent', responsibleUserName: 'Synthetic foreign owner', status: 'new', receivedAt: new Date() } });
    manifest.phase = 'seeded'; durable(privatePath(), manifest);
    return manifest;
  } finally { await prisma.$disconnect(); }
}
export async function prebootXlsxEvidence(prisma: PrismaClient, manifest: XlsxAcceptanceManifest) {
  assert.equal(manifest.phase, 'seeded'); await assertXlsxOwnership(prisma, manifest, true);
  assert.equal(process.env.BUG221_RUNTIME_STOPPED, 'true', 'S4 runs before either HTTP listener');
  assert.equal(process.env.DATABASE_URL, xlsxAcceptanceTarget().url); assert.equal(process.env.DATABASE_AUTO_CONNECT, 'true'); assert.equal(process.env.TENANT_GUARD_GLOBAL, 'true');
  assert.equal(await prisma.salesRfq.count({ where: { id: manifest.foreignRfqId, tenantId: manifest.foreignTenant.id } }), 1);
  assert.equal(await prisma.salesRfq.count({ where: { id: manifest.unknownRfqId } }), 0);
  // CLI-only real-source loading keeps Playwright's browser discovery from
  // parsing Nest parameter decorators. tsx executes this preboot path; the
  // browser uses only the undecorated workbook/manifest/PG-read helpers.
  const { AttachmentsService } = require('../../src/attachments/attachments.service') as typeof import('../../src/attachments/attachments.service');
  const { TenantContextService } = require('../../src/common/tenant-context.service') as typeof import('../../src/common/tenant-context.service');
  const { RequestContextService } = require('../../src/common/request-context.service') as typeof import('../../src/common/request-context.service');
  const { PrismaService } = require('../../src/database/prisma.service') as typeof import('../../src/database/prisma.service');
  const { wrapPrismaServiceWithTenantGuard } = require('../../src/database/tenant-guard.proxy') as typeof import('../../src/database/tenant-guard.proxy');
  const { AuditService } = require('../../src/users/audit.service') as typeof import('../../src/users/audit.service');
  const context = new TenantContextService(), base = new PrismaService(context);
  try {
    assert.equal(await base.connectIfConfigured(), true);
    const guarded = wrapPrismaServiceWithTenantGuard(base);
    // Real production dependencies. Optional quota/email collaborators are not
    // required by the RFQ denial path, which exits before any persistence.
    const service = new AttachmentsService(guarded, new AuditService(guarded, context, new RequestContextService()), context);
    const user = manifest.users[0]!, role = cloneDefaultAuthRoles().find((entry) => entry.code === user.role)!;
    const actor: AuthUser = { id: user.id, tenantId: manifest.tenant.id, login: user.login, displayName: user.displayName, roles: [user.role], permissions: role.permissions };
    assert(actor.permissions.includes('rfq.write'));
    const before = await xlsxSnapshot(prisma, manifest), workbook = await syntheticXlsx(manifest.runId);
    const refusals: Array<{ status: number; message: string }> = [];
    for (const parentId of [manifest.foreignRfqId, manifest.unknownRfqId]) {
      try {
        await context.run(manifest.tenant.id, () => service.uploadBinary({ entityType: 'rfq', entityId: parentId, category: 'specification' }, { originalname: workbook.name, mimetype: workbook.mimeType, size: workbook.buffer.length, buffer: workbook.buffer } as Express.Multer.File, actor));
        assert.fail('Production service accepted inaccessible parent');
      } catch (error) {
        assert(error instanceof HttpException); assert.equal(error.getStatus(), 404); assert.equal(error.message, 'Attachment parent not found');
        refusals.push({ status: error.getStatus(), message: error.message });
      }
      assert.deepEqual(await xlsxSnapshot(prisma, manifest), before, 'Denied service call changed domain, file or quota state');
    }
    const after = await xlsxSnapshot(prisma, manifest);
    await prisma.$transaction(async (tx) => {
      await tx.salesRfq.deleteMany({ where: { id: manifest.foreignRfqId, tenantId: manifest.foreignTenant.id } });
      // Tenant creation installs this custody row through the real migration
      // trigger; its foreign key deliberately does not cascade on deletion.
      await tx.emailSecurityState.deleteMany({ where: { tenantId: manifest.foreignTenant.id } });
      await tx.tenant.delete({ where: { id: manifest.foreignTenant.id } });
    });
    const foreignCleanup = { tenants: await prisma.tenant.count({ where: { id: manifest.foreignTenant.id } }), rfqs: await prisma.salesRfq.count({ where: { tenantId: manifest.foreignTenant.id } }), attachments: await prisma.attachment.count({ where: { tenantId: manifest.foreignTenant.id } }), files: files(resolve(manifest.storageRoot, 'attachments', manifest.foreignTenant.id)).length };
    assert(Object.values(foreignCleanup).every((count) => count === 0));
    const scopedTables = await prisma.$queryRaw<Array<{ table_name: string }>>`SELECT table_name FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'tenantId' ORDER BY table_name`;
    for (const { table_name: table } of scopedTables) {
      assert.match(table, /^[a-zA-Z0-9_]+$/);
      const [row] = await prisma.$queryRawUnsafe<Array<{ count: bigint }>>(`SELECT COUNT(*) AS count FROM "${table}" WHERE "tenantId"::text = $1`, manifest.foreignTenant.id);
      assert.equal(Number(row!.count), 0, `Foreign graph remains in ${table}`);
      (foreignCleanup as Record<string, number>)[table] = 0;
    }
    manifest.phase = 'singleton'; manifest.preboot = { kind: 'foreign-live-parent-service-pg', refusals, before, after, foreignCleanup };
    durable(privatePath(), manifest); await assertXlsxOwnership(prisma, manifest);
    return { kind: manifest.preboot.kind, refusals, foreignCleanup, singleton: true };
  } finally { await base.$disconnect(); }
}

/** Root stops both owned process groups first. Unknown graph/storage preserves checkpoints. */
export async function cleanupXlsxAcceptanceFixture(prisma: PrismaClient, manifest: XlsxAcceptanceManifest) {
  assert.equal(process.env.BUG221_RUNTIME_STOPPED, 'true'); await assertXlsxOwnership(prisma, manifest, true);
  const tenantIds = [manifest.tenant.id, manifest.foreignTenant.id];
  for (const row of await prisma.attachment.findMany()) {
    assert(tenantIds.includes(row.tenantId) && row.entityType === 'rfq' && row.storageKey);
    assert.equal(await prisma.salesRfq.count({ where: { tenantId: row.tenantId, id: row.entityId } }), 1);
    assert(resolve(row.storageKey).startsWith(`${manifest.storageRoot}${sep}attachments${sep}${row.tenantId}${sep}rfq${sep}${row.entityId}${sep}`));
  }
  const knownFiles = new Set([...(await prisma.attachment.findMany()).map((row) => row.storageKey), ...(manifest.cleanupFiles ?? [])]);
  for (const path of files(manifest.storageRoot)) assert(knownFiles.has(path), 'Unowned physical file: preserve checkpoint');
  manifest.cleanupFiles = files(manifest.storageRoot);
  durable(privatePath(), manifest); // Compensate a crash after DB deletion but before physical removal.
  await prisma.$transaction(async (tx) => {
    const where = { tenantId: { in: tenantIds } };
    await tx.captureMetricEvidence.deleteMany({ where }); await tx.captureBaselineMetric.deleteMany({ where }); await tx.captureBaseline.deleteMany({ where });
    await tx.captureOperationalLink.deleteMany({ where }); await tx.captureEvent.deleteMany({ where }); await tx.captureRecord.deleteMany({ where }); await tx.captureSourceRun.deleteMany({ where });
    await tx.handoff.deleteMany({ where }); await tx.taskEvent.deleteMany({ where }); await tx.sysAlert.deleteMany({ where }); await tx.task.deleteMany({ where });
    await tx.apiIdempotencyKey.deleteMany({ where }); await tx.authAuditEvent.deleteMany({ where }); await tx.attachment.deleteMany({ where });
    await tx.salesRfq.deleteMany({ where }); await tx.salesIntakeThread.deleteMany({ where });
    await tx.crmCompany.deleteMany({ where }); await tx.catalogProduct.deleteMany({ where });
    await tx.notificationLog.deleteMany({ where }); await tx.notificationRule.deleteMany({ where });
    await tx.aiProviderRoute.deleteMany({ where }); await tx.aiProviderProfile.deleteMany({ where }); await tx.aiInteractionLog.deleteMany({ where });
    await tx.communicationPolicy.deleteMany({ where }); await tx.pricingRule.deleteMany({ where }); await tx.docDocumentTemplate.deleteMany({ where });
    await tx.wikiDocument.deleteMany({ where }); await tx.wikiCollection.deleteMany({ where }); await tx.userSavedView.deleteMany({ where });
    await tx.legalAcceptance.deleteMany({ where }); await tx.tenantLifecycleLog.deleteMany({ where }); await tx.systemSettings.deleteMany({ where }); await tx.emailSecurityState.deleteMany({ where });
    await tx.authLoginAttempt.deleteMany({ where: { OR: [{ userId: { in: manifest.users.map((user) => user.id) } }, { identifier: { in: manifest.users.map((user) => user.login.toLowerCase()) } }] } });
    await tx.authUser.deleteMany({ where }); await tx.authRole.deleteMany({ where });
    await tx.tenant.deleteMany({ where: { id: { in: tenantIds } } });
    assert.deepEqual(await databaseCounts(tx), manifest.baseline, 'Unknown persisted residue: transaction rolled back, preserve checkpoint');
    assert.equal(await migrationPresetFingerprint(tx), manifest.migrationPresetFingerprint, 'Migration presets changed: roll back cleanup before physical deletion');
  }, { timeout: 30_000 });
  for (const tenantId of tenantIds) {
    const path = resolve(manifest.storageRoot, 'attachments', tenantId);
    assert(path.startsWith(`${manifest.storageRoot}${sep}attachments${sep}`));
    if (existsSync(path)) { files(path); rmSync(path, { recursive: true }); }
  }
  assert.equal(files(manifest.storageRoot).length, 0);
  const residual = await databaseCounts(prisma); assert.deepEqual(residual, manifest.baseline);
  assert.equal(await migrationPresetFingerprint(prisma), manifest.migrationPresetFingerprint);
  manifest.phase = 'cleaned'; durable(privatePath(), manifest);
  // Retain source-bound private checkpoints until root's independent postcleanup
  // SQL verification. The helper never removes compensation evidence itself.
  const addedResidual = Object.fromEntries(Object.entries(residual).map(([table, count]) => [table, count - manifest.baseline[table]!]));
  return { residual, addedResidual, migrationPresetFingerprint: manifest.migrationPresetFingerprint, files: 0, quota: 0, phase: manifest.phase, checkpointsRetained: true };
}
async function cli() {
  if (process.argv.includes('--prepare')) {
    const manifest = await prepareXlsxAcceptanceFixture(); console.log(JSON.stringify({ prepared: true, runId: manifest.runId, phase: manifest.phase })); return;
  }
  const manifest = loadXlsxAcceptanceManifest(), prisma = new PrismaClient({ datasources: { db: { url: xlsxAcceptanceTarget().url } } });
  try {
    let result: unknown;
    if (process.argv.includes('--preboot-evidence')) result = await prebootXlsxEvidence(prisma, manifest);
    else if (process.argv.includes('--cleanup')) result = await cleanupXlsxAcceptanceFixture(prisma, manifest);
    else if (process.argv.includes('--readback')) {
      await assertXlsxOwnership(prisma, manifest); const rows = await prisma.attachment.findMany({ where: { tenantId: manifest.tenant.id } });
      result = await Promise.all(rows.map((row) => readbackXlsxAttachment(prisma, manifest, row.id)));
    } else { await assertXlsxOwnership(prisma, manifest, true); const state = await xlsxSnapshot(prisma, manifest); result = { phase: manifest.phase, rfqs: state.rfqs.length, captures: state.captures.length, tasks: state.tasks.length, attachments: state.attachments.length, files: state.files.length, quota: state.tenants.map((tenant) => ({ id: tenant.id, bytes: tenant.storageUsedBytes })) }; }
    console.log(JSON.stringify({ runId: manifest.runId, result }));
  } finally { await prisma.$disconnect(); }
}
if (require.main === module && process.argv.some((arg) => ['--prepare', '--preboot-evidence', '--inspect', '--readback', '--cleanup'].includes(arg))) cli().catch(() => { console.error('BUG221 fixture operation failed; preserve private checkpoints and inspect the owned target.'); process.exitCode = 1; });
