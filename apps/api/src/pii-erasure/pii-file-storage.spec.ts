import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { inspectErasureFile, uniqueErasureStorage, unlinkErasureFile } from './pii-file-storage';

// node:fs exports are non-configurable, so statSync is replaced through a transparent proxy that
// delegates every other access (including spies on the real module) to node:fs.
let mockStatSync: ((...args: unknown[]) => unknown) | null = null;
jest.mock('node:fs', () => {
  const actual = jest.requireActual<typeof import('node:fs')>('node:fs');
  return new Proxy(actual, { get: (target, key) => (key === 'statSync' && mockStatSync ? mockStatSync : Reflect.get(target, key)) });
});

/** Transaction stub: the first store scan returns these identities, the other two stores none. */
function storeRows(identities: string[]) {
  const pages = [identities.map((identity, index) => ({ id: `00000000-0000-4000-8000-00000000000${index}`, identity })), [], []];
  return { $queryRaw: jest.fn(async () => pages.shift() ?? []) } as never;
}

describe('PII local file safety', () => {
  let root: string;
  const previous = process.env.UPLOADS_DIR;
  beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'pii-file-unit-')); process.env.UPLOADS_DIR = root; });
  afterEach(() => { if (previous === undefined) delete process.env.UPLOADS_DIR; else process.env.UPLOADS_DIR = previous; fs.rmSync(root, { recursive: true, force: true }); });
  it('rejects escape and content changes; explicit pending recovery accepts a missing leaf', () => {
    const file = path.join(root, 'file'); fs.writeFileSync(file, 'abc');
    const snapshot = inspectErasureFile(file, 3);
    expect(() => inspectErasureFile(path.join(root, '..', 'outside'), 3)).toThrow();
    fs.writeFileSync(file, 'xyz'); expect(() => unlinkErasureFile(file, 3, snapshot.digest!)).toThrow('file_changed');
    expect(fs.existsSync(file)).toBe(true);
    fs.unlinkSync(file); expect(() => inspectErasureFile(file, 3)).toThrow();
    expect(inspectErasureFile(file, 3, true).digest).toBeNull();
  });
  it('rejects a file that shares its inode with a hard link', () => {
    const file = path.join(root, 'file'); fs.writeFileSync(file, 'abc');
    fs.linkSync(file, path.join(root, 'hardlink'));
    expect(() => inspectErasureFile(file, 3)).toThrow();
  });
  // Windows without developer mode refuses to create symlinks; Linux, where production runs, always proves this.
  it('rejects a symlink path', () => {
    const file = path.join(root, 'file'); fs.writeFileSync(file, 'abc');
    try { fs.symlinkSync(file, path.join(root, 'symlink')); }
    catch (error) { if (process.platform === 'win32' && (error as NodeJS.ErrnoException).code === 'EPERM') return; throw error; }
    expect(() => inspectErasureFile(path.join(root, 'symlink'), 3)).toThrow();
  });
  it('treats distinct files whose 64-bit file IDs round to the same number as unique (BUG-240)', async () => {
    const target = path.join(root, 'target'); fs.writeFileSync(target, 'abc');
    const other = path.join(root, 'other'); fs.writeFileSync(other, 'xyz');
    // NTFS file IDs above 2^53 that differ only in low bits are equal once converted to Number.
    const ids = new Map([[path.resolve(target), 2n ** 60n], [path.resolve(other), 2n ** 60n + 1n]]);
    expect(Number(ids.get(path.resolve(target)))).toBe(Number(ids.get(path.resolve(other))));
    const realStat = jest.requireActual<typeof import('node:fs')>('node:fs').statSync;
    mockStatSync = (file, options) => {
      const real = realStat(file as fs.PathLike, options as never) as fs.Stats | fs.BigIntStats;
      const ino = ids.get(path.resolve(String(file)));
      if (ino === undefined) return real;
      return (options as fs.StatSyncOptions | undefined)?.bigint ? { ...real, dev: 7n, ino } : { ...real, dev: 7, ino: Number(ino) };
    };
    try {
      await expect(uniqueErasureStorage(storeRows([target, other]), target, Date.now() + 5_000)).resolves.toBe('unique');
    } finally { mockStatSync = null; }
  });
  it('still treats a real hard link to the same file as shared storage', async () => {
    const target = path.join(root, 'target'); fs.writeFileSync(target, 'abc');
    const alias = path.join(root, 'alias'); fs.linkSync(target, alias);
    await expect(uniqueErasureStorage(storeRows([target, alias]), target, Date.now() + 5_000)).resolves.toBe('shared');
  });
  it('applies native Attachment 25 MiB and Wiki 50 MiB admission bounds before reading bytes', () => {
    const file = path.join(root, 'sparse');
    const descriptor = fs.openSync(file, 'w');
    try { fs.ftruncateSync(descriptor, 50 * 1024 * 1024 + 1); } finally { fs.closeSync(descriptor); }
    const read = jest.spyOn(jest.requireActual<typeof import('node:fs')>('node:fs'), 'readFileSync');
    try {
      expect(() => inspectErasureFile(file, 50 * 1024 * 1024 + 1, false, 50 * 1024 * 1024)).toThrow('unsafe_or_changed_file');
      expect(read).not.toHaveBeenCalled();
    } finally { read.mockRestore(); }
  });
  it('uses native cwd-relative identity, never uploads-root relative identity', () => {
    const nativeRoot = fs.mkdtempSync(path.join(process.cwd(), 'pii-native-'));
    try {
      process.env.UPLOADS_DIR = nativeRoot;
      const file = path.join(nativeRoot, 'file'); fs.writeFileSync(file, 'abc');
      const relative = path.relative(process.cwd(), file);
      expect(inspectErasureFile(relative, 3).absolute).toBe(file);
      expect(() => inspectErasureFile('file', 3)).toThrow('unsafe_storage_path');
      expect(() => inspectErasureFile(path.join(nativeRoot, 'dir') + '/../file', 3)).toThrow();
    } finally { fs.rmSync(nativeRoot, { recursive: true, force: true }); }
  });
});
