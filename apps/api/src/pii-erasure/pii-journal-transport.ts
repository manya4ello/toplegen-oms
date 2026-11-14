import { createHmac, timingSafeEqual } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { execFile } from 'node:child_process';

export const JOURNAL_ZERO = '0'.repeat(64);
export interface JournalHead { cursor: number; hash: string }
export interface JournalEvent { id: string; phase: 'intent' | 'commit' | 'abort' | 'history' | 'exclusion'; operation: string; payload: unknown }
export interface JournalRecord { cursor: number; previous: string; installation: string; tenant: string; event: JournalEvent; hash: string }
export interface JournalConfig { installation: string; tenant: string; host: string; port: number; user: string; identityFile: string; knownHostsFile: string; hmacKeyFile: string; pinFile: string }
export function journalJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : item);
}
export function journalFingerprint(key: Buffer, value: unknown): string { return createHmac('sha256', key).update(journalJson(value)).digest('hex'); }
function equal(a: string, b: string) { return /^[a-f0-9]{64}$/.test(a) && /^[a-f0-9]{64}$/.test(b) && timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex')); }
export function journalConfiguration(): JournalConfig | null {
  const file = process.env.PII_JOURNAL_CONFIG_FILE || '/run/toplegen-erasure/config.json';
  if (!existsSync(file)) return null;
  const value = JSON.parse(readFileSync(file, 'utf8')) as JournalConfig;
  if (![value.installation, value.tenant, value.host, value.user].every(x => typeof x === 'string' && /^[A-Za-z0-9_.:-]+$/.test(x))
    || !Number.isSafeInteger(value.port) || value.port < 1 || value.port > 65535
    || ![value.identityFile, value.knownHostsFile, value.hmacKeyFile, value.pinFile].every(x => typeof x === 'string' && x.startsWith('/'))) throw new Error('PII_JOURNAL_CONFIG_INVALID');
  return value;
}
/** The pin is independently provisioned outside restored DB/uploads, never auto-created. */
export class JournalTransport {
  readonly key: Buffer;
  constructor(readonly config: JournalConfig, private readonly requestOverride?: (request: unknown) => Promise<any>) {
    this.key = Buffer.from(readFileSync(config.hmacKeyFile, 'utf8').trim(), 'utf8');
    if (!/^[a-f0-9]{64}$/.test(this.key.toString('utf8'))) throw new Error('PII_JOURNAL_KEY_INVALID');
  }
  fingerprint(value: unknown) { return journalFingerprint(this.key, value); }
  private pin(): JournalHead {
    const saved = JSON.parse(readFileSync(this.config.pinFile, 'utf8'));
    if (saved.installation !== this.config.installation || saved.tenant !== this.config.tenant || !Number.isSafeInteger(saved.cursor) || saved.cursor < 0
      || !equal(saved.mac ?? '', this.fingerprint({ installation: saved.installation, tenant: saved.tenant, cursor: saved.cursor, hash: saved.hash }))) throw new Error('PII_JOURNAL_PIN_INVALID');
    return { cursor: saved.cursor, hash: saved.hash };
  }
  private async savePin(head: JournalHead, records: JournalRecord[]) {
    const lock = `${this.config.pinFile}.lock`, deadline = Date.now() + 2000;
    for (;;) {
      try { mkdirSync(lock, { mode: 0o700 }); break; }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || Date.now() >= deadline) throw new Error('PII_JOURNAL_PIN_LOCKED');
        await new Promise(resolve => setTimeout(resolve, 20));
      }
    }
    try {
    const current = this.pin();
    // Another process may have verified a successor while this reader awaited SSH.
    if (current.cursor > head.cursor) throw new Error('PII_JOURNAL_CHANGED_RETRY');
    if ((current.cursor ? records[current.cursor - 1]?.hash : JOURNAL_ZERO) !== current.hash) throw new Error('PII_JOURNAL_PIN_CONFLICT');
    const value = { installation: this.config.installation, tenant: this.config.tenant, ...head };
    const file = `${this.config.pinFile}.next`;
    writeFileSync(file, journalJson({ ...value, mac: this.fingerprint(value) }) + '\n', { mode: 0o600 });
    const fd = openSync(file, 'r'); try { fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(file, this.config.pinFile);
    const dir = openSync(dirname(file), 'r'); try { fsyncSync(dir); } finally { closeSync(dir); }
    } finally { rmdirSync(lock); }
  }
  private request(request: Record<string, unknown>): Promise<any> {
    const input = { installation: this.config.installation, tenant: this.config.tenant, ...request };
    if (this.requestOverride) return this.requestOverride(input);
    return new Promise((resolve, reject) => {
      const child = execFile('ssh', ['-F', '/dev/null', '-o', 'BatchMode=yes', '-o', 'IdentitiesOnly=yes', '-o', 'StrictHostKeyChecking=yes',
        '-o', `UserKnownHostsFile=${this.config.knownHostsFile}`, '-o', 'ConnectTimeout=5', '-i', this.config.identityFile,
        '-p', String(this.config.port), `${this.config.user}@${this.config.host}`, 'journal-v1'], { timeout: 8000, maxBuffer: 8 * 1024 * 1024 }, (error, output) => {
          if (error) reject(new Error('PII_JOURNAL_UNAVAILABLE')); else { try { resolve(JSON.parse(output)); } catch { reject(new Error('PII_JOURNAL_INVALID_RESPONSE')); } }
        });
      child.stdin?.end(journalJson(input));
    });
  }
  async read(): Promise<{ head: JournalHead; records: JournalRecord[] }> {
    const pin = this.pin(), records: JournalRecord[] = [];
    let previous = JOURNAL_ZERO, head: JournalHead | undefined;
    do {
      const page = await this.request({ action: 'read', after: records.length });
      if (!page.head || !Number.isSafeInteger(page.head.cursor) || page.head.cursor < records.length || !Array.isArray(page.records)) throw new Error('PII_JOURNAL_INVALID_HEAD');
      if (head && journalJson(head) !== journalJson(page.head)) throw new Error('PII_JOURNAL_CHANGED_RETRY');
      head = page.head;
      for (const record of page.records as JournalRecord[]) {
        const { hash, ...payload } = record;
        if (record.cursor !== records.length + 1 || record.previous !== previous || record.installation !== this.config.installation || record.tenant !== this.config.tenant
          || !equal(hash, this.fingerprint(payload))) throw new Error('PII_JOURNAL_CHAIN_INVALID');
        records.push(record); previous = hash;
      }
      if (!page.records.length && records.length !== head!.cursor) throw new Error('PII_JOURNAL_GAP');
    } while (records.length < head!.cursor);
    if (!head || head.cursor !== records.length || head.hash !== previous || pin.cursor > head.cursor || (pin.cursor ? records[pin.cursor - 1]?.hash : JOURNAL_ZERO) !== pin.hash) throw new Error('PII_JOURNAL_ROLLBACK');
    await this.savePin(head, records);
    return { head, records };
  }
  async append(event: JournalEvent): Promise<JournalRecord> {
    const before = await this.read();
    const old = before.records.find(r => r.event.id === event.id);
    if (old) { if (journalJson(old.event) !== journalJson(event)) throw new Error('PII_JOURNAL_EVENT_CONFLICT'); return old; }
    const reply = await this.request({ action: 'append', expected: before.head, event });
    const after = await this.read();
    const record = after.records.find(r => r.event.id === event.id);
    if (!record || journalJson(record.event) !== journalJson(event) || journalJson(reply.record) !== journalJson(record)) throw new Error('PII_JOURNAL_ACK_INVALID');
    return record;
  }
}
