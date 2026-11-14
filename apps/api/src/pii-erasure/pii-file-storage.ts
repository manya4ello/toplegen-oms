import { Prisma } from '@prisma/client';
import { ConflictException } from '@nestjs/common';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';

/** Only server-owned metadata is accepted. No caller path reaches this helper. */
export function inspectErasureFile(storagePath: string, expectedSize: number, allowMissing = false, maxBytes = 25 * 1024 * 1024) {
  const root = path.resolve(process.env.UPLOADS_DIR ?? path.resolve(process.cwd(), 'uploads'));
  // Native Attachment/CRM readers resolve relative paths against cwd, not root.
  // Reject ambiguous foreign-platform forms and traversal before normalization.
  if (!storagePath || storagePath.split(/[\\/]/).includes('..')
    || (path.sep === '/' && (storagePath.includes('\\') || /^[A-Za-z]:/.test(storagePath)))) throw new ConflictException('unsafe_storage_path');
  const absolute = path.resolve(storagePath);
  const relative = path.relative(root, absolute);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new ConflictException('unsafe_storage_path');
  const segments = path.resolve(absolute).split(path.sep);
  let current = path.parse(absolute).root;
  for (const segment of segments.slice(1)) {
    current = path.join(current, segment);
    try {
      if (fs.lstatSync(current).isSymbolicLink()) throw new ConflictException('symlink_storage');
    } catch (error) {
      if (allowMissing && current === absolute && (error as NodeJS.ErrnoException).code === 'ENOENT') return { absolute, digest: null };
      if (error instanceof ConflictException) throw error;
      throw new ConflictException('storage_unavailable');
    }
  }
  const stat = fs.lstatSync(absolute);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size !== expectedSize || stat.size > maxBytes) throw new ConflictException('unsafe_or_changed_file');
  return { absolute, digest: createHash('sha256').update(fs.readFileSync(absolute)).digest('hex') };
}

export function unlinkErasureFile(storagePath: string, size: number, digest: string, deadline?: number, maxBytes?: number) {
  const file = inspectErasureFile(storagePath, size, true, maxBytes);
  if (file.digest === null) return; // Only callers with durable pending intent may use this path.
  if (file.digest !== digest) throw new ConflictException('file_changed');
  if (deadline !== undefined && Date.now() >= deadline) throw new ConflictException('storage_scan_incomplete');
  try { fs.unlinkSync(file.absolute); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
}

export async function uniqueErasureStorage(tx: Prisma.TransactionClient, storagePath: string, deadline: number, expectedReferences = 1): Promise<'unique' | 'shared' | 'unresolved' | 'incomplete'> {
    const target = path.resolve(storagePath);
    // File identities are compared as bigint: NTFS file IDs exceed 2^53 after record reuse, and as
    // JavaScript numbers distinct files collide and would be preserved as "shared" (BUG-240).
    let targetIdentity: fs.BigIntStats | null = null;
    try { targetIdentity = fs.statSync(target, { bigint: true }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return 'unresolved'; }
    let matches = 0;
    // Cross-tenant identities stay internal. All three native readers use cwd.
    for (const store of [
      { table: 'attachments', column: 'storageKey' },
      { table: 'crm_activity_attachments', column: 'storagePath' },
      { table: 'wiki_documents', column: 'storagePath' },
    ]) {
      let cursor: string | null = null;
      for (;;) {
        if (Date.now() >= deadline) return 'incomplete';
        const rows: Array<{ id: string; identity: string }> = await tx.$queryRaw<Array<{ id: string; identity: string }>>(Prisma.sql`
          SELECT id::text AS id, ${Prisma.raw('"' + store.column + '"')} AS identity
          FROM ${Prisma.raw(store.table)}
          WHERE ${Prisma.raw('"' + store.column + '"')} IS NOT NULL
            ${cursor ? Prisma.sql`AND id > ${cursor}::uuid` : Prisma.empty}
          ORDER BY id LIMIT 256`);
        for (const row of rows) {
          if (Date.now() >= deadline) return 'incomplete';
          // Native readers treat empty identities as metadata-only; URLs are not local files.
          if (!row.identity || /^[a-z][a-z0-9+.-]*:\/\//i.test(row.identity)) continue;
          if (path.sep === '/' && (row.identity.includes('\\') || /^[A-Za-z]:/.test(row.identity))) return 'unresolved';
          const candidate = path.resolve(row.identity);
          if (candidate === target) matches++;
          else {
            try {
              const resolved = fs.realpathSync(candidate), stat = fs.statSync(resolved, { bigint: true });
              if (resolved === target || (targetIdentity && stat.dev === targetIdentity.dev && stat.ino === targetIdentity.ino)) matches++;
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return 'unresolved';
              // Resolve parent aliases even after the target leaf was unlinked.
              // Other missing referenced bytes make completeness unprovable.
              try {
                if (path.join(fs.realpathSync(path.dirname(candidate)), path.basename(candidate)) === target) matches++;
                else return 'unresolved';
              } catch { return 'unresolved'; }
            }
          }
          if (matches > expectedReferences) return 'shared';
        }
        if (rows.length < 256) break;
        const last: { id: string; identity: string } | undefined = rows.at(-1);
        if (!last) return 'incomplete';
        cursor = last.id;
      }
    }
    return matches === expectedReferences ? 'unique' : 'unresolved';
  }
