import {
  BadRequestException,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { createTransport, type Transporter } from 'nodemailer';
import Imap from 'node-imap';
import { simpleParser } from 'mailparser';
import type { IncomingEmailAttachmentEnvelope } from './email.types';
import { PrismaService } from '../database/prisma.service';
import { InboxService } from '../inbox/inbox.service';
import { TenantContextService } from '../common/tenant-context.service';
import { SUPPLIER_EVIDENCE_MAX_RESPONSE_BYTES } from '../procurement/supplier-response-evidence.types';

export interface SmtpImapConfig {
  smtpHost: string;
  smtpPort: number;
  smtpUser: string;
  smtpPass: string;
  imapHost: string;
  imapPort: number;
  imapUser: string;
  imapPass: string;
  imapSsl: boolean;
  fromName: string;
  fromEmail: string;
}

export interface TestConnectionResult {
  ok: boolean;
  smtp: { ok: boolean; error?: string };
  imap: { ok: boolean; error?: string };
}

export type EmailHealthState =
  | 'untested' // saved but never polled
  | 'ok' // last poll succeeded
  | 'imap-failing' // last poll failed (or last error after last success)
  | 'paused' // BUG-125: self-paused after N consecutive failures
  | 'failing'; // reserved for future SMTP health (currently unused)

/** BUG-125: how many back-to-back IMAP errors before we tear down the poll loop. */
const POLL_PAUSE_THRESHOLD = 10;

export interface SmtpImapConnectionView {
  tenantId: string;
  userId: string;
  smtpHost: string;
  smtpPort: number;
  smtpUser: string;
  smtpPass: string;
  imapHost: string;
  imapPort: number;
  imapUser: string;
  imapPass: string;
  imapSsl: boolean;
  fromName: string;
  fromEmail: string;
  isActive: boolean;
  lastImapOkAt: string | null;
  lastImapErrorAt: string | null;
  lastImapError: string | null;
  consecutiveImapErrors: number;
  imapPollPaused: boolean;
  /** Server-computed convenience for the UI — derived from the timestamps above. */
  state: EmailHealthState;
}

interface UserSmtpState {
  tenantId: string;
  config: SmtpImapConfig;
  transporter: Transporter;
  pollInterval: ReturnType<typeof setInterval> | null;
}

@Injectable()
export class SmtpImapService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SmtpImapService.name);

  // Per-user SMTP/IMAP state map: userId -> UserSmtpState
  private readonly userStates = new Map<string, UserSmtpState>();

  constructor(
    private readonly prismaService: PrismaService,
    private readonly inboxService: InboxService,
    private readonly tenantContext: TenantContextService,
  ) {}

  async onModuleInit(): Promise<void> {
    const isConnected = await this.prismaService.connectIfConfigured();
    if (!isConnected) return;

    // Load all active connections at startup
    const rows = await this.prismaService.smtpImapConnection.findMany({
      where: { isActive: true },
    });

    for (const row of rows) {
      await this.loadAndActivate(row.userId, row.tenantId);
    }
  }

  onModuleDestroy(): void {
    for (const [, state] of this.userStates.entries()) {
      if (state.pollInterval) {
        clearInterval(state.pollInterval);
      }
    }
    this.userStates.clear();
  }

  private async loadAndActivate(
    userId: string,
    tenantId: string,
  ): Promise<void> {
    const row = await this.prismaService.smtpImapConnection.findUnique({
      where: { tenantId_userId: { tenantId, userId } },
    });
    if (!row || !row.isActive || !row.smtpPass || !row.imapPass) return;
    if (row.imapPollPaused) {
      // BUG-125: don't restart polling for paused rows on server boot —
      // the creds are presumed still broken until the user re-saves.
      this.logger.log(
        `IMAP polling stays paused for user ${userId} (${row.consecutiveImapErrors} prior failures)`,
      );
      return;
    }

    const config: SmtpImapConfig = {
      smtpHost: row.smtpHost,
      smtpPort: row.smtpPort,
      smtpUser: row.smtpUser,
      smtpPass: row.smtpPass,
      imapHost: row.imapHost,
      imapPort: row.imapPort,
      imapUser: row.imapUser,
      imapPass: row.imapPass,
      imapSsl: row.imapSsl,
      fromName: row.fromName,
      fromEmail: row.fromEmail,
    };

    const transporter = this.createTransporterFor(config);
    const pollInterval = setInterval(() => {
      void this.pollInboxForUser(userId, tenantId, config).catch((err) =>
        this.logger.error(
          `IMAP poll error for user ${userId}: ${err instanceof Error ? err.message : String(err)}`,
        ),
      );
    }, 60_000);

    this.userStates.set(userId, {
      tenantId,
      config,
      transporter,
      pollInterval,
    });
  }

  private createTransporterFor(config: SmtpImapConfig): Transporter {
    return createTransport({
      host: config.smtpHost,
      port: config.smtpPort,
      secure: config.smtpPort === 465,
      auth: {
        user: config.smtpUser,
        pass: config.smtpPass,
      },
    });
  }

  async getConnection(
    tenantId: string,
    userId: string,
  ): Promise<SmtpImapConnectionView | null> {
    if (!this.prismaService.connectionEnabled) return null;
    const row = await this.prismaService.smtpImapConnection.findUnique({
      where: { tenantId_userId: { tenantId, userId } },
    });
    if (!row) return null;
    return {
      tenantId: row.tenantId,
      userId: row.userId,
      smtpHost: row.smtpHost,
      smtpPort: row.smtpPort,
      smtpUser: row.smtpUser,
      smtpPass: '***',
      imapHost: row.imapHost,
      imapPort: row.imapPort,
      imapUser: row.imapUser,
      imapPass: '***',
      imapSsl: row.imapSsl,
      fromName: row.fromName,
      fromEmail: row.fromEmail,
      isActive: row.isActive,
      lastImapOkAt: row.lastImapOkAt?.toISOString() ?? null,
      lastImapErrorAt: row.lastImapErrorAt?.toISOString() ?? null,
      lastImapError: row.lastImapError,
      consecutiveImapErrors: row.consecutiveImapErrors,
      imapPollPaused: row.imapPollPaused,
      state: this.computeState(
        row.lastImapOkAt,
        row.lastImapErrorAt,
        row.imapPollPaused,
      ),
    };
  }

  private computeState(
    okAt: Date | null,
    errAt: Date | null,
    paused: boolean,
  ): EmailHealthState {
    if (paused) return 'paused';
    if (!okAt && !errAt) return 'untested';
    if (okAt && (!errAt || okAt >= errAt)) return 'ok';
    return 'imap-failing';
  }

  private async recordPollOutcome(
    userId: string,
    ok: boolean,
    error?: string,
  ): Promise<void> {
    if (!this.prismaService.connectionEnabled) return;
    const now = new Date();
    const truncated = error ? error.slice(0, 500) : null;

    if (ok) {
      // Success — reset the BUG-125 counter and any prior pause flag. The
      // poll interval is still running (we never paused on success), so
      // nothing else to schedule.
      await this.prismaService.smtpImapConnection.updateMany({
        where: { userId },
        data: {
          lastImapOkAt: now,
          lastImapError: null,
          consecutiveImapErrors: 0,
          imapPollPaused: false,
        },
      });
      return;
    }

    // Failure path — bump counter and persist the message. We read the
    // post-increment value back so we can decide whether to pause the loop.
    await this.prismaService.smtpImapConnection.updateMany({
      where: { userId },
      data: {
        lastImapErrorAt: now,
        lastImapError: truncated ?? 'Unknown IMAP error',
        consecutiveImapErrors: { increment: 1 },
      },
    });

    // BUG-125: if we just crossed the threshold, tear down the in-memory
    // interval and mark the row paused. The poll loop will not resume
    // until configureConnection (or onModuleInit on a fresh server) runs.
    const row = await this.prismaService.smtpImapConnection.findFirst({
      where: { userId },
      select: { consecutiveImapErrors: true, imapPollPaused: true },
    });
    if (
      row &&
      !row.imapPollPaused &&
      row.consecutiveImapErrors >= POLL_PAUSE_THRESHOLD
    ) {
      const state = this.userStates.get(userId);
      if (state?.pollInterval) {
        clearInterval(state.pollInterval);
        state.pollInterval = null;
      }
      await this.prismaService.smtpImapConnection.updateMany({
        where: { userId },
        data: { imapPollPaused: true },
      });
      this.logger.warn(
        `IMAP polling paused for user ${userId} after ${row.consecutiveImapErrors} consecutive failures. Re-save credentials to resume.`,
      );
    }
  }

  configureConnection(
    cfg: SmtpImapConfig,
    tenantId: string,
    userId: string,
  ): Promise<void> {
    void cfg;
    void tenantId;
    void userId;
    return Promise.reject(
      new BadRequestException({
        code: 'LEGACY_SMTP_IMAP_WRITE_DISABLED',
        message: 'Use the protected SMTP/IMAP connector registry',
      }),
    );
  }

  /**
   * BUG-124: hard-delete the user's SmtpImapConnection row and tear down
   * in-memory state. The wizard pre-fills from this row, so leaving a stale
   * row around is worse than wiping it — there's no useful history to keep
   * for an integration the user has explicitly disconnected.
   */
  async disconnect(
    tenantId: string,
    userId: string,
  ): Promise<{ deleted: boolean }> {
    const state = this.userStates.get(userId);
    if (state?.pollInterval) {
      clearInterval(state.pollInterval);
    }
    this.userStates.delete(userId);

    if (!this.prismaService.connectionEnabled) {
      return { deleted: false };
    }
    const result = await this.prismaService.smtpImapConnection.deleteMany({
      where: { tenantId, userId },
    });
    this.logger.log(
      `SmtpImap disconnected (tenant=${tenantId}, user=${userId}, rows=${result.count})`,
    );
    return { deleted: result.count > 0 };
  }

  async testConnection(cfg: SmtpImapConfig): Promise<TestConnectionResult> {
    const smtp = await this.testSmtp(cfg);
    const imap = await this.testImap(cfg);
    return { ok: smtp.ok && imap.ok, smtp, imap };
  }

  private async testSmtp(
    cfg: SmtpImapConfig,
  ): Promise<{ ok: boolean; error?: string }> {
    try {
      const transport = createTransport({
        host: cfg.smtpHost,
        port: cfg.smtpPort,
        secure: cfg.smtpPort === 465,
        auth: { user: cfg.smtpUser, pass: cfg.smtpPass },
      });
      await transport.verify();
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /**
   * BUG-122: prior to this, the wizard's "test" step only verified SMTP and
   * silently accepted any IMAP creds — including BUG-121's `smtp.gmail.com:993`
   * mishap. We now probe IMAP for real: connect → openBox(INBOX, readOnly) →
   * disconnect, with a 10s timeout. Wraps node-imap's event API in a Promise
   * so callers get a single ok/error verdict.
   */
  private testImap(
    cfg: SmtpImapConfig,
  ): Promise<{ ok: boolean; error?: string }> {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (result: { ok: boolean; error?: string }) => {
        if (settled) return;
        settled = true;
        try {
          imap.end();
        } catch {
          // ignore — the underlying socket is already torn down
        }
        resolve(result);
      };

      const imap = new Imap({
        user: cfg.imapUser,
        password: cfg.imapPass,
        host: cfg.imapHost,
        port: cfg.imapPort,
        tls: cfg.imapSsl,
        tlsOptions: { rejectUnauthorized: false },
        // node-imap typings don't expose these but the lib accepts them.
        connTimeout: 10_000,
        authTimeout: 10_000,
      } as unknown as Imap.Config);

      const watchdog = setTimeout(
        () =>
          finish({
            ok: false,
            error: 'IMAP timed out (10s) — host unreachable or wrong port',
          }),
        10_500,
      );

      imap.once('error', (err: Error) => {
        clearTimeout(watchdog);
        finish({ ok: false, error: err.message || 'IMAP connection failed' });
      });

      imap.once('end', () => {
        clearTimeout(watchdog);
        // Only treat 'end' as success if we never errored out first.
        finish({ ok: true });
      });

      imap.once('ready', () => {
        imap.openBox('INBOX', true, (err) => {
          clearTimeout(watchdog);
          if (err) {
            finish({ ok: false, error: err.message || 'Could not open INBOX' });
            return;
          }
          finish({ ok: true });
        });
      });

      try {
        imap.connect();
      } catch (err) {
        clearTimeout(watchdog);
        finish({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    });
  }

  async sendEmail(
    to: string,
    subject: string,
    body: string,
    userId: string,
  ): Promise<void> {
    const state = this.userStates.get(userId);
    if (!state) {
      throw new Error('SMTP not configured for this user');
    }
    await state.transporter.sendMail({
      from: state.config.fromName
        ? `"${state.config.fromName}" <${state.config.fromEmail}>`
        : state.config.fromEmail,
      to,
      subject,
      text: body,
    });
  }

  async pollInbox(): Promise<void> {
    for (const [userId, state] of this.userStates.entries()) {
      await this.pollInboxForUser(userId, state.tenantId, state.config);
    }
  }

  private async pollInboxForUser(
    userId: string,
    tenantId: string,
    cfg: SmtpImapConfig,
  ): Promise<void> {
    return new Promise<void>((resolve) => {
      let pollSettled = false;
      const recordOutcome = (ok: boolean, error?: string) => {
        if (pollSettled) return;
        pollSettled = true;
        void this.recordPollOutcome(userId, ok, error).catch(() => {
          // Recording is best-effort — never let it break the poll loop.
        });
      };

      const imap = new Imap({
        user: cfg.imapUser,
        password: cfg.imapPass,
        host: cfg.imapHost,
        port: cfg.imapPort,
        tls: cfg.imapSsl,
        tlsOptions: { rejectUnauthorized: false },
      });

      imap.once('error', (err: Error) => {
        this.logger.error(`IMAP error for user ${userId}: ${err.message}`);
        recordOutcome(false, err.message);
        resolve();
      });

      imap.once('end', () => {
        // 'end' fires after both successful and errored sessions; the
        // recordOutcome guard ensures we don't overwrite a failure with ok.
        recordOutcome(true);
        resolve();
      });

      imap.once('ready', () => {
        imap.openBox('INBOX', false, (err, box) => {
          if (err) {
            this.logger.error(
              `IMAP openBox error for user ${userId}: ${err.message}`,
            );
            recordOutcome(false, err.message);
            imap.end();
            return;
          }

          // node-imap's callback typing is void-only; the promise is fully
          // contained and every exit settles the IMAP session explicitly.
          // eslint-disable-next-line @typescript-eslint/no-misused-promises
          imap.search(['UNSEEN'], async (searchErr, uids) => {
            if (searchErr || !uids || uids.length === 0) {
              imap.end();
              return;
            }

            const connectorId = `smtp-imap:${userId}`;
            const providerMessageIds = uids.map((uid) =>
              buildImapProviderMessageId({
                connectorId,
                mailbox: 'INBOX',
                uidValidity: String(box.uidvalidity),
                uid,
              }),
            );
            const observedSourceRunByProviderMessageId = new Map<
              string,
              string
            >();
            try {
              const observedAt = new Date().toISOString();
              for (const providerMessageIdChunk of chunkImapProviderMessageIds(
                providerMessageIds,
              )) {
                const observedBatch = await this.tenantContext.run(
                  tenantId,
                  () =>
                    this.inboxService.observeEmailBatch({
                      provider: 'imap',
                      connectorId,
                      providerMessageIds: providerMessageIdChunk,
                      observedAt,
                      watermarkAfter: String(Math.max(...uids)),
                    }),
                );
                if (observedBatch.sourceRunId) {
                  for (const providerMessageId of observedBatch.observedProviderMessageIds) {
                    observedSourceRunByProviderMessageId.set(
                      providerMessageId,
                      observedBatch.sourceRunId,
                    );
                  }
                }
              }
            } catch (observationError) {
              this.logger.error(
                `Failed to observe IMAP poll for user ${userId}: ${String(observationError)}`,
              );
              recordOutcome(false, String(observationError));
              imap.end();
              return;
            }

            const failObserved = async (
              uid: number | null,
              error: unknown,
            ): Promise<void> => {
              this.logger.error(
                `Mail parse error for user ${userId}: ${String(error)}`,
              );
              if (uid === null) return;
              const providerMessageId = buildImapProviderMessageId({
                connectorId: `smtp-imap:${userId}`,
                mailbox: 'INBOX',
                uidValidity: String(box.uidvalidity),
                uid,
              });
              try {
                await this.tenantContext.run(tenantId, () =>
                  this.inboxService.failObservedEmail({
                    connectorId: `smtp-imap:${userId}`,
                    providerMessageId,
                    sourceRunId:
                      observedSourceRunByProviderMessageId.get(
                        providerMessageId,
                      ),
                    reasonCode: 'message_parse_failed',
                  }),
                );
              } catch (captureError) {
                this.logger.error(
                  `Failed to surface IMAP parse failure for user ${userId}: ${String(captureError)}`,
                );
              }
            };

            const fetchOne = (requestedUid: number): Promise<void> =>
              new Promise<void>((resolveFetch, rejectFetch) => {
                const fetch = imap.fetch([requestedUid], { bodies: '' });
                let processing: Promise<void> = Promise.resolve();

                fetch.on('message', (msg, sequenceNumber) => {
                  let bodyPromise: Promise<Buffer> | null = null;
                  let uid: number | null = null;

                  msg.once('attributes', (attributes: { uid?: number }) => {
                    uid = attributes.uid ?? null;
                  });
                  msg.on('body', (stream) => {
                    bodyPromise = collectBoundedImapBody(stream);
                  });

                  processing = new Promise<void>((resolveMessage) => {
                    msg.once('end', () => {
                      void (async () => {
                        const raw = bodyPromise
                          ? await bodyPromise
                          : Buffer.alloc(0);
                        const parsed = await simpleParser(raw);
                        const fromAddr = parsed.from?.value?.[0]?.address ?? '';
                        const fromName = parsed.from?.value?.[0]?.name ?? null;
                        const subject = parsed.subject ?? '(no subject)';
                        const rawHtml =
                          typeof parsed.html === 'string' ? parsed.html : '';
                        const bodyText =
                          parsed.text ?? rawHtml.replace(/<[^>]+>/g, '') ?? '';
                        const identity = selectImapMessageIdentity({
                          connectorId: `smtp-imap:${userId}`,
                          mailbox: 'INBOX',
                          uidValidity: String(box.uidvalidity),
                          uid,
                          sequenceNumber,
                          messageId: parsed.messageId,
                        });
                        const receivedAt = (
                          parsed.date ?? new Date()
                        ).toISOString();
                        const attachmentIntake = buildImapAttachmentIntake(
                          parsed.attachments,
                        );
                        await this.tenantContext.run(tenantId, () =>
                          this.inboxService.createThreadFromEmail(
                            {
                              gmailMessageId: identity.messageId,
                              provider: 'imap',
                              providerMessageId: identity.providerMessageId,
                              rfcMessageId: parsed.messageId ?? null,
                              connectorId: `smtp-imap:${userId}`,
                              sourceRunId:
                                observedSourceRunByProviderMessageId.get(
                                  identity.providerMessageId,
                                ),
                              fromEmail: fromAddr,
                              fromName,
                              subject,
                              bodyText,
                              receivedAt,
                              attachments: attachmentIntake.attachments,
                              attachmentLoader: async (descriptor) => ({
                                encoding: 'buffer' as const,
                                data: await attachmentIntake.loadAttachment(
                                  descriptor,
                                ),
                              }),
                            },
                            userId,
                          ),
                        );
                      })()
                        .catch((error: unknown) => failObserved(uid, error))
                        .finally(resolveMessage);
                    });
                  });
                });

                fetch.once('error', rejectFetch);
                fetch.once('end', () => {
                  void processing.then(resolveFetch, rejectFetch);
                });
              });

            void (async () => {
              try {
                await processImapUidsSequentially(uids, fetchOne);
              } catch (fetchError) {
                this.logger.error(
                  `IMAP fetch error for user ${userId}: ${String(fetchError)}`,
                );
                recordOutcome(false, String(fetchError));
              } finally {
                imap.end();
              }
            })();
          });
        });
      });

      imap.connect();
    });
  }
}

const MAX_CAPTURE_OBSERVATIONS_PER_BATCH = 1000;
export const MAX_IMAP_DECODED_ATTACHMENT_BUNDLE_BYTES =
  SUPPLIER_EVIDENCE_MAX_RESPONSE_BYTES;
export const MAX_IMAP_BASE64_ATTACHMENT_BYTES =
  Math.ceil(MAX_IMAP_DECODED_ATTACHMENT_BUNDLE_BYTES / 3) * 4;
export const IMAP_MIME_AND_BODY_ALLOWANCE_BYTES = 5 * 1024 * 1024;
export const MAX_IMAP_RAW_MESSAGE_BYTES =
  MAX_IMAP_BASE64_ATTACHMENT_BYTES + IMAP_MIME_AND_BODY_ALLOWANCE_BYTES;

export function nextImapRawMessageSize(
  current: number,
  chunkLength: number,
): number {
  const next = current + chunkLength;
  if (next > MAX_IMAP_RAW_MESSAGE_BYTES) {
    throw new Error(`IMAP message exceeds ${MAX_IMAP_RAW_MESSAGE_BYTES} bytes`);
  }
  return next;
}

export function collectBoundedImapBody(
  stream: NodeJS.ReadableStream,
  maxBytes = MAX_IMAP_RAW_MESSAGE_BYTES,
): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    const buffers: Buffer[] = [];
    let size = 0;
    let failure: Error | null = null;
    stream.on('data', (value: Buffer | string) => {
      if (failure) return;
      const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
      try {
        const next = size + chunk.length;
        if (next > maxBytes) {
          throw new Error(`IMAP message exceeds ${maxBytes} bytes`);
        }
        size = next;
        buffers.push(chunk);
      } catch (error) {
        failure = error as Error;
        buffers.length = 0;
      }
    });
    stream.once('error', reject);
    stream.once('end', () => {
      if (failure) reject(failure);
      else resolve(Buffer.concat(buffers, size));
    });
  });
}

export async function processImapUidsSequentially(
  uids: readonly number[],
  handler: (uid: number) => Promise<void>,
): Promise<void> {
  for (const uid of uids) await handler(uid);
}

interface ParsedImapAttachment {
  filename?: string | null;
  contentType?: string | null;
  contentDisposition?: string | null;
  contentId?: string | null;
  size?: number | null;
  content: Buffer;
}

/** Preserve mailparser attachments instead of discarding them at intake. */
export function mapImapIncomingAttachments(
  attachments: readonly ParsedImapAttachment[],
): readonly IncomingEmailAttachmentEnvelope[] {
  return attachments.map((attachment, ordinal) => ({
    providerAttachmentId: null,
    providerPartPath: `imap-attachment:${ordinal}`,
    ordinal,
    fileName: attachment.filename?.trim() || `unnamed-attachment-${ordinal}`,
    mimeType:
      attachment.contentType?.trim().toLowerCase() ||
      'application/octet-stream',
    contentId: attachment.contentId?.trim() || null,
    disposition: attachment.contentDisposition?.trim().toLowerCase() || null,
    declaredSize:
      typeof attachment.size === 'number'
        ? attachment.size
        : attachment.content.length,
  }));
}

/** Keeps byte ownership local to the single parsed IMAP message. */
export function buildImapAttachmentIntake(
  parsed: readonly ParsedImapAttachment[],
): {
  attachments: readonly IncomingEmailAttachmentEnvelope[];
  loadAttachment: (
    descriptor: IncomingEmailAttachmentEnvelope,
  ) => Promise<Buffer>;
} {
  const attachments = mapImapIncomingAttachments(parsed);
  const contentByPath = new Map(
    attachments.map((descriptor, index) => [
      descriptor.providerPartPath,
      parsed[index]!.content,
    ]),
  );
  return {
    attachments,
    loadAttachment: (descriptor) => {
      const content = contentByPath.get(descriptor.providerPartPath);
      if (!content) throw new Error('IMAP attachment bytes are unavailable');
      return Promise.resolve(content);
    },
  };
}

export function chunkImapProviderMessageIds(
  providerMessageIds: string[],
): string[][] {
  const chunks: string[][] = [];
  for (
    let offset = 0;
    offset < providerMessageIds.length;
    offset += MAX_CAPTURE_OBSERVATIONS_PER_BATCH
  ) {
    chunks.push(
      providerMessageIds.slice(
        offset,
        offset + MAX_CAPTURE_OBSERVATIONS_PER_BATCH,
      ),
    );
  }
  return chunks;
}

export function buildImapProviderMessageId(input: {
  connectorId: string;
  mailbox: string;
  uidValidity: string;
  uid: number;
}): string {
  return `imap:${input.connectorId}:${input.mailbox}:${input.uidValidity}:${input.uid}`;
}

export function selectImapMessageIdentity(input: {
  connectorId: string;
  mailbox: string;
  uidValidity: string;
  uid: number | null;
  sequenceNumber: number;
  messageId?: string;
}): { providerMessageId: string; messageId: string } {
  if (input.uid === null) {
    throw new Error(
      `IMAP message ${input.sequenceNumber} is missing a stable UID`,
    );
  }
  const providerMessageId = buildImapProviderMessageId({
    connectorId: input.connectorId,
    mailbox: input.mailbox,
    uidValidity: input.uidValidity,
    uid: input.uid,
  });
  return {
    providerMessageId,
    messageId: input.messageId?.trim() || providerMessageId,
  };
}
