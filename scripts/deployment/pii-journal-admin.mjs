#!/usr/bin/env node
// Run only with the API stopped. Never starts Nest or providers.
import { createRequire } from 'node:module';
const requireApi = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const { PrismaClient } = requireApi('@prisma/client');
const { journalConfiguration, JournalTransport } = requireApi('./dist/pii-erasure/pii-journal-transport.js');
const { enrollJournal, exportJournalHistory, reconcileJournalExports } = requireApi('./dist/pii-erasure/pii-journal-administration.js');
const modes = { enroll: enrollJournal, history: exportJournalHistory, reconcile: reconcileJournalExports };
const prisma = new PrismaClient();
try {
  const mode = process.argv[2], config = journalConfiguration();
  if (process.argv[3] !== '--api-stopped' || !Object.hasOwn(modes, mode) || !config || process.env.PII_JOURNAL_REQUIRED !== 'true') throw new Error('PII_JOURNAL_ADMIN_PRECONDITION');
  const result = await modes[mode](prisma, new JournalTransport(config));
  console.log(JSON.stringify({ status: 'complete', result }));
} catch { console.error('PII_JOURNAL_ADMIN_FAILED; admission remains closed until continuity is resolved'); process.exitCode = 1; }
finally { await prisma.$disconnect(); }
