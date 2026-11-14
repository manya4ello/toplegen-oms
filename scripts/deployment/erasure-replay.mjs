#!/usr/bin/env node
// Offline only: never import AppModule or start listeners/background providers.
import { execFile, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { isIP } from 'node:net';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';

export const JOURNAL_MOUNT = '/run/toplegen-erasure';
export const RESTORE_UPLOADS_ROOT = '/app/apps/api/uploads';

/** Secrets travel through the child environment, never argv or diagnostics. */
export async function runErasureOffline(env, container, database, mode, metadata = null, volume = null) {
  // The managed DB bridge is internal: sharing its namespace would block SSH.
  // A one-shot host-network process reaches that bridge IP without publishing DB.
  let address;
  try {
    const { stdout } = await promisify(execFile)('docker', ['inspect', '--format', '{{json .NetworkSettings.Networks}}', container], { timeout: 10000, maxBuffer: 65536 });
    const addresses = [...new Set(Object.values(JSON.parse(stdout)).map(network => network.IPAddress).filter(value => isIP(value) === 4))];
    if (addresses.length !== 1) throw new Error('ambiguous database address');
    [address] = addresses;
  } catch { throw new Error('PII offline database network is unavailable or ambiguous'); }
  const databaseUrl = new URL(env.DATABASE_URL);
  databaseUrl.hostname = address;
  databaseUrl.port = '5432';
  databaseUrl.pathname = `/${database}`;
  const directory = resolve(env.PII_JOURNAL_DIRECTORY || './.erasure-journal');
  const args = ['run', '--rm', '-i', '--network', 'host',
    '-e', 'DATABASE_URL', '-e', `PII_JOURNAL_CONFIG_FILE=${JOURNAL_MOUNT}/config.json`,
    '-e', `PII_JOURNAL_REQUIRED=${env.PII_JOURNAL_REQUIRED || 'false'}`,
    '-v', `${directory}:${JOURNAL_MOUNT}`,
    ...(volume ? ['-v', `${volume}:${RESTORE_UPLOADS_ROOT}`] : []),
    env.TOPLEGEN_API_IMAGE, 'node', '/app/scripts/deployment/erasure-replay.mjs', mode];
  return new Promise((accept, reject) => {
    const child = spawn('docker', args, { env: { ...process.env, DATABASE_URL: databaseUrl.toString() }, stdio: ['pipe', 'pipe', 'pipe'] });
    let output = '', overflow = false;
    child.stdout.on('data', chunk => { output += chunk.toString(); if (output.length > 65536) { overflow = true; child.kill(); } });
    child.stderr.resume(); // Never surface connection strings or provider diagnostics.
    child.on('error', () => reject(new Error('PII offline container could not start')));
    child.on('close', code => {
      if (code !== 0 || overflow) return reject(new Error('PII offline journal verification failed; restore admission remains closed'));
      try { accept(JSON.parse(output)); } catch { reject(new Error('PII offline journal returned invalid metadata')); }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(metadata));
  });
}

export async function offlineMain(mode, metadata) {
  if (!['backup-floor', 'replay'].includes(mode)) throw new Error('PII_OFFLINE_MODE_INVALID');
  process.env.UPLOADS_DIR = RESTORE_UPLOADS_ROOT;
  const requireApi = createRequire(new URL('../../apps/api/package.json', import.meta.url));
  const { PrismaClient } = requireApi('@prisma/client');
  const { journalConfiguration, JournalTransport } = requireApi('./dist/pii-erasure/pii-journal-transport.js');
  const prisma = new PrismaClient();
  try {
    const config = journalConfiguration();
    const [table] = await prisma.$queryRawUnsafe("SELECT to_regclass('public.pii_journal_states') IS NOT NULL AS present");
    const states = table.present ? await prisma.piiJournalState.findMany() : [];
    if (!config) {
      const marker = resolve(dirname(process.env.PII_JOURNAL_CONFIG_FILE || `${JOURNAL_MOUNT}/config.json`), 'enrolled.json');
      if (states.length || metadata?.status === 'enrolled' || existsSync(marker) || process.env.PII_JOURNAL_REQUIRED === 'true') throw new Error('PII_JOURNAL_CONFIG_REQUIRED');
      if (metadata !== null && (metadata?.version !== 1 || metadata?.status !== 'not-enrolled')) throw new Error('PII_JOURNAL_BACKUP_METADATA_INVALID');
      return { version: 1, status: 'not-enrolled', guarantee: false };
    }
    if (states.length !== 1 || states[0].tenantId !== config.tenant || states[0].installation !== config.installation) throw new Error('PII_JOURNAL_ENROLLMENT_REQUIRED');
    const transport = new JournalTransport(config);
    if (mode === 'backup-floor') {
      const { head, records } = await transport.read();
      if (!states[0].historyReady || records.some(r => r.event.phase === 'exclusion')
        || records.some(r => r.event.phase === 'intent' && !records.some(c => c.event.operation === r.event.operation && ['commit', 'abort'].includes(c.event.phase)))) throw new Error('PII_JOURNAL_BACKUP_HISTORY_UNSUPPORTED');
      if (states[0].cursor !== head.cursor || states[0].headHash !== head.hash) throw new Error('PII_JOURNAL_BACKUP_NOT_SETTLED');
      return { version: 1, status: 'enrolled', installation: config.installation, tenant: config.tenant,
        floor: head, sourceUploadsRoot: RESTORE_UPLOADS_ROOT };
    }
    if (metadata?.version !== 1 || metadata.status !== 'enrolled' || metadata.installation !== config.installation
      || metadata.tenant !== config.tenant || metadata.sourceUploadsRoot !== RESTORE_UPLOADS_ROOT || !metadata.floor) throw new Error('PII_JOURNAL_BACKUP_METADATA_REQUIRED');
    const { replayErasureJournal } = requireApi('./dist/pii-erasure/pii-journal-replay.js');
    const head = await replayErasureJournal(prisma, transport, metadata.floor, RESTORE_UPLOADS_ROOT);
    return { version: 1, status: 'replayed', cursor: head.cursor, hash: head.hash };
  } finally { await prisma.$disconnect(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let input = '';
  for await (const chunk of process.stdin) { input += chunk; if (input.length > 65536) throw new Error('PII_METADATA_TOO_LARGE'); }
  offlineMain(process.argv[2], JSON.parse(input || 'null')).then(
    result => process.stdout.write(JSON.stringify(result) + '\n'),
    () => { console.error('PII_OFFLINE_VERIFICATION_FAILED'); process.exitCode = 1; },
  );
}
