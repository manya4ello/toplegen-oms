import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { ApiError, apiFetch } from '@/lib/api';
import type { InboxThreadListItem, InboxThreadMetrics, InboxThreadWorkspace } from '@/lib/domain';
import { getSessionToken } from '@/lib/session';
import { ChannelIndicator, type Channel } from '@/components/pill';
import { INBOX_THREAD_STATUS_LABEL } from '@/lib/labels';
import { getServerLocale } from '@/lib/server-locale';
import { RouteEmptyState } from '@/components/empty-state';
import { ComposeEmailButton } from '@/components/compose-email-button';
import { ConversationPane } from './_components/conversation-pane';
import { Composer } from './_components/composer';
import { SideRail } from './_components/side-rail';
import { InboxShortcuts } from './_components/inbox-shortcuts';
import { ThreadOutcomePanel } from './_components/thread-outcome-panel';
import { WorkMatchPanel } from './_components/work-match';
import { InboxMetrics } from './_components/inbox-metrics';
import { canReviewSupplierOffers } from './[threadId]/supplier-offer-review-access';

export const metadata = { title: 'Inbox | Toplegen' };

const LIMIT = 50;

interface InboxThreadsResponse {
  items: InboxThreadListItem[];
  total: number;
  limit: number;
  offset: number;
}

function sourceToChannel(source: string): Channel {
  const s = source.toLowerCase();
  if (s.includes('telegram')) return 'telegram';
  if (s.includes('whatsapp')) return 'whatsapp';
  if (s.includes('sms')) return 'sms';
  if (s.includes('voice') || s.includes('phone')) return 'voice';
  if (s.includes('web') || s.includes('chat')) return 'web';
  return 'email';
}

type FolderDef = { id: string; label?: string; status?: string; section?: string };
const STATUS_FOLDERS: FolderDef[] = [
  { section: 'Status', id: '__status' },
  { id: 'all', label: 'All' },
  { id: 'new', label: 'New', status: 'new' },
  { id: 'assigned', label: 'Assigned', status: 'assigned' },
  { id: 'linked', label: 'Linked', status: 'linked' },
  { id: 'converted', label: 'Converted', status: 'converted' },
  { id: 'archived', label: 'Archived', status: 'archived' },
];

const CHANNEL_FOLDERS: { id: string; label: string; source: string; channel: Channel }[] = [
  { id: 'email', label: 'Email', source: 'email', channel: 'email' },
  { id: 'telegram', label: 'Telegram', source: 'telegram', channel: 'telegram' },
  { id: 'whatsapp', label: 'WhatsApp', source: 'whatsapp', channel: 'whatsapp' },
];

function relativeTime(iso: string): string {
  const d = Date.parse(iso);
  if (Number.isNaN(d)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - d) / 1000));
  if (diffSec < 60) return `${diffSec}s`;
  const min = Math.floor(diffSec / 60);
  if (min < 60) return `${min}m`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h`;
  const day = Math.floor(hr / 24);
  if (day < 7) return `${day}d`;
  return new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

function buildHref(params: { q?: string; status?: string; source?: string; thread?: string; page?: number }): string {
  const u = new URLSearchParams();
  if (params.q) u.set('q', params.q);
  if (params.status) u.set('status', params.status);
  if (params.source) u.set('source', params.source);
  if (params.thread) u.set('thread', params.thread);
  if (params.page && params.page > 1) u.set('page', String(params.page));
  const qs = u.toString();
  return qs ? `/app/inbox?${qs}` : '/app/inbox';
}

export default async function InboxPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; status?: string; source?: string; thread?: string; page?: string }>;
}) {
  const token = await getSessionToken();
  if (!token) redirect('/login');

  const { t, locale } = await getServerLocale();
  const p = t.pages.inbox;

  const { q, status, source, thread, page } = await searchParams;
  const currentPage = Math.max(1, parseInt(page ?? '1', 10) || 1);
  const offset = (currentPage - 1) * LIMIT;

  const apiParams = new URLSearchParams();
  if (q) apiParams.set('q', q);
  if (status) apiParams.set('status', status);
  if (source) apiParams.set('source', source);
  apiParams.set('limit', String(LIMIT));
  apiParams.set('offset', String(offset));

  let inbox: InboxThreadsResponse;
  try {
    inbox = await apiFetch<InboxThreadsResponse>(`/inbox/threads?${apiParams.toString()}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  }
  let metrics = await apiFetch<InboxThreadMetrics>('/inbox/threads/metrics', {
    headers: { Authorization: `Bearer ${token}` },
  });

  // Optional: load workspace for the active thread (in-place conversation pane).
  let workspace: InboxThreadWorkspace | null = null;
  if (thread) {
    try {
      workspace = await apiFetch<InboxThreadWorkspace>(`/inbox/threads/${thread}/workspace`, {
        headers: { Authorization: `Bearer ${token}` },
      });
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 404)) throw error;
    }
    if (workspace) {
      // Opening the exact workspace records the personal read receipt. Fetch
      // the authoritative counters again so a deep link outside this page or
      // filter does not render a stale unread total.
      metrics = await apiFetch<InboxThreadMetrics>('/inbox/threads/metrics', {
        headers: { Authorization: `Bearer ${token}` },
      });
    }
  }

  // BUG-120: empty Inbox should not push a "Connect email" CTA when email is
  // already wired up. Pull the connection state so we can pick the right copy.
  let emailConnected = false;
  try {
    const { connection } = await apiFetch<{
      connection: { isActive: boolean; state?: 'untested' | 'ok' | 'imap-failing' | 'failing' } | null;
    }>(`/email/smtp/connection`, { headers: { Authorization: `Bearer ${token}` } });
    emailConnected = !!connection?.isActive;
  } catch {
    emailConnected = false;
  }

  let supplierOfferReviewAllowed = false;
  let inboxWriteAllowed = false;
  let communicationSendAllowed = false;
  let communicationApproveAllowed = false;
  let aiDraftAllowed = false;
  let extractionReadAllowed = false;
  let extractionRunAllowed = false;
  let extractionReviewAllowed = false;
  let extractionCompanyReadAllowed = false;
  try {
    const me = await apiFetch<{ user: { permissions: string[] } }>("/auth/me", {
      headers: { Authorization: `Bearer ${token}` },
    });
    const permissions = me.user.permissions;
    supplierOfferReviewAllowed = canReviewSupplierOffers(permissions);
    inboxWriteAllowed = permissions.includes('inbox.write');
    communicationSendAllowed = permissions.includes('communication.send');
    communicationApproveAllowed = permissions.includes('communication.approve');
    aiDraftAllowed = permissions.includes('ai.use');
    extractionReadAllowed = permissions.includes('inbox.read') && permissions.includes('products.read');
    extractionRunAllowed = extractionReadAllowed && inboxWriteAllowed && aiDraftAllowed;
    extractionReviewAllowed = extractionReadAllowed && inboxWriteAllowed;
    extractionCompanyReadAllowed = permissions.includes('companies.read');
  } catch {
    // Hide the launcher when permission discovery is unavailable.
  }

  const activeStatus = status ?? 'all';
  const activeSource = source ?? null;
  const totalPages = Math.ceil(inbox.total / inbox.limit) || 1;

  // Query string used by the shortcut hook to preserve filters when navigating
  // between threads. Excludes `thread=` (the hook adds/removes it).
  const baseQs = (() => {
    const u = new URLSearchParams();
    if (q) u.set('q', q);
    if (status) u.set('status', status);
    if (source) u.set('source', source);
    if (currentPage > 1) u.set('page', String(currentPage));
    return u.toString();
  })();
  const currentThreadIndex = thread
    ? inbox.items.findIndex((item) => item.id === thread)
    : -1;
  const nextThread =
    currentThreadIndex >= 0
      ? (inbox.items[currentThreadIndex + 1] ??
        inbox.items[currentThreadIndex - 1] ??
        null)
      : null;
  const listHref = buildHref({ q, status, source, page: currentPage });
  const currentHref = buildHref({
    q,
    status,
    source,
    thread: workspace?.thread.id,
    page: currentPage,
  });
  const nextHref = nextThread
    ? buildHref({ q, status, source, thread: nextThread.id, page: currentPage })
    : listHref;
  const outcomePanel = (instance: 'narrow' | 'wide') =>
    workspace ? <>{workspace.workMatch && <WorkMatchPanel match={workspace.workMatch} threadId={workspace.thread.id} locale={locale} canWrite={inboxWriteAllowed} />}{workspace.thread.status !== 'archived' && (
      <ThreadOutcomePanel
        threadId={workspace.thread.id}
        version={workspace.thread.version}
        linkedEntityType={workspace.thread.linkedEntityType}
        linkedEntityId={workspace.thread.linkedEntityId}
        controlledTaskId={workspace.controlledTaskId}
        canWrite={inboxWriteAllowed}
        nextHref={nextHref}
        currentHref={currentHref}
        copy={p.outcome}
        instance={instance}
      />
    )}</> : null;

  return (
    <main
      className="flex flex-col"
      style={{
        height: 'calc(100vh - 56px)',
        background: 'var(--bg-canvas)',
      }}
    >
      <div className="flex min-h-0 flex-1">
      <InboxShortcuts
        threadIds={inbox.items.map((it) => it.id)}
        currentThreadId={thread ?? null}
        baseQueryString={baseQs}
      />

      {/* ── Pane 1: Folders ───────────────────────────────────────── */}
      <aside
        className="hidden flex-shrink-0 flex-col gap-1 overflow-y-auto border-e px-2 py-3 md:flex"
        style={{
          width: 220,
          background: 'var(--bg-surface)',
          borderColor: 'var(--border-1)',
        }}
      >
        <header className="px-2 pb-2">
          <p
            className="font-mono text-[10px] uppercase tracking-[0.22em]"
            style={{ color: 'var(--text-3)' }}
          >
            {p.eyebrow}
          </p>
          <h1
            className="mt-0.5 text-[18px] font-semibold tracking-tight"
            style={{ color: 'var(--text-1)' }}
          >
            {p.heading}
          </h1>
          <p className="mt-0.5 text-[11px]" style={{ color: 'var(--text-3)' }}>
            {p.subtitle}
          </p>
        </header>

        {STATUS_FOLDERS.map((f) => {
          if (f.section) {
            return (
              <p
                key={f.id}
                className="mt-2 px-2 pt-1 font-mono text-[10px] uppercase tracking-[0.18em]"
                style={{ color: 'var(--text-3)' }}
              >
                {f.section}
              </p>
            );
          }
          const active = activeStatus === f.id;
          return (
            <Link
              key={f.id}
              href={buildHref({ q, status: f.status, source: source, thread })}
              scroll={false}
              className="flex h-7 items-center justify-between rounded-md px-2.5 text-[12.5px]"
              style={{
                background: active ? 'var(--accent-tint)' : 'transparent',
                color: active ? 'var(--accent)' : 'var(--text-2)',
                fontWeight: active ? 600 : 500,
              }}
            >
              <span>{f.label}</span>
              {active && (
                <span className="tabular-nums text-[11px]" style={{ color: 'var(--text-3)' }}>
                  {inbox.total}
                </span>
              )}
            </Link>
          );
        })}

        <p
          className="mt-3 px-2 pt-1 font-mono text-[10px] uppercase tracking-[0.18em]"
          style={{ color: 'var(--text-3)' }}
        >
          Channels
        </p>
        {CHANNEL_FOLDERS.map((c) => {
          const active = activeSource === c.source;
          return (
            <Link
              key={c.id}
              href={buildHref({ q, status, source: active ? undefined : c.source, thread })}
              scroll={false}
              className="flex h-7 items-center gap-2 rounded-md px-2.5 text-[12.5px]"
              style={{
                background: active ? 'var(--accent-tint)' : 'transparent',
                color: active ? 'var(--accent)' : 'var(--text-2)',
                fontWeight: active ? 600 : 500,
              }}
            >
              <span style={{ color: active ? 'var(--accent)' : 'var(--text-3)' }} aria-hidden>
                <ChannelIndicator channel={c.channel} size={13} />
              </span>
              <span>{c.label}</span>
            </Link>
          );
        })}
      </aside>

      {/* ── Pane 2: Thread list ───────────────────────────────────── */}
      <section
        className={`${workspace ? 'hidden lg:flex' : 'flex'} flex-shrink-0 flex-col overflow-hidden border-e`}
        style={{
          width: 380,
          background: 'var(--bg-surface)',
          borderColor: 'var(--border-1)',
        }}
      >
        <header
          className="flex flex-col gap-2 px-3 py-2.5"
          style={{ borderBottom: '1px solid var(--border-1)' }}
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-[14px] font-semibold tracking-tight" style={{ color: 'var(--text-1)' }}>
              {status ? INBOX_THREAD_STATUS_LABEL[status] ?? status : p.allThreads}
              {source && (
                <span className="ms-2 text-[11.5px] font-normal" style={{ color: 'var(--text-3)' }}>
                  · {source}
                </span>
              )}
            </h2>
            <div className="flex items-center gap-2">
              <span className="text-[11px] tabular-nums" style={{ color: 'var(--text-3)' }}>
                {inbox.total}
              </span>
              {inboxWriteAllowed && communicationSendAllowed ? <ComposeEmailButton /> : null}
            </div>
          </div>
          <InboxMetrics metrics={metrics} copy={p.metrics} />
          <form action="/app/inbox" className="relative">
            {status && <input type="hidden" name="status" value={status} />}
            {source && <input type="hidden" name="source" value={source} />}
            {thread && <input type="hidden" name="thread" value={thread} />}
            <svg
              className="pointer-events-none absolute start-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2"
              style={{ color: 'var(--text-3)' }}
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth="1.8"
              aria-hidden
            >
              <circle cx="11" cy="11" r="6" />
              <path d="M20 20l-4-4" />
            </svg>
            <input
              type="search"
              name="q"
              defaultValue={q ?? ''}
              placeholder={p.searchPlaceholder}
              className="h-8 w-full rounded-md border ps-8 pe-3 text-[12.5px] outline-none focus:ring-2 focus:ring-[var(--accent-border)]"
              style={{ background: 'var(--bg-surface-2)', borderColor: 'var(--border-1)', color: 'var(--text-1)' }}
            />
          </form>
        </header>

        <div className="flex-1 overflow-y-auto">
          {inbox.items.length === 0 ? (
            !q && !status && !source ? (
              emailConnected ? (
                <div className="flex flex-col items-center justify-center gap-2 px-6 py-16 text-center">
                  <p className="text-[13px]" style={{ color: 'var(--text-2)' }}>
                    Inbox пуст
                  </p>
                  <p className="text-[12px]" style={{ color: 'var(--text-3)' }}>
                    Почта подключена, но входящих писем пока нет.
                  </p>
                </div>
              ) : (
                <div className="px-4 py-4">
                  <RouteEmptyState route="inbox" />
                </div>
              )
            ) : (
              <div className="flex flex-col items-center justify-center gap-2 px-6 py-16 text-center">
                <p className="text-[13px]" style={{ color: 'var(--text-3)' }}>
                  {status
                    ? p.noThreadsWithStatus.replace('{status}', INBOX_THREAD_STATUS_LABEL[status] ?? status)
                    : p.noThreads}
                </p>
              </div>
            )
          ) : (
            inbox.items.map((it) => {
              const channel = sourceToChannel(it.sourceType);
              const isUnread = Boolean(it.isUnread) && it.id !== workspace?.thread.id;
              const isActive = it.id === thread;
              const latestIsOutgoing = it.latestDirection === 'outgoing';
              const counterparty = latestIsOutgoing
                ? it.latestRecipients?.join(', ') || '—'
                : it.senderText;
              return (
                <Link
                  key={it.id}
                  href={buildHref({ q, status, source, thread: it.id, page: currentPage })}
                  scroll={false}
                  className="block px-3 py-2.5 transition"
                  style={{
                    borderBottom: '1px solid var(--border-1)',
                    background: isActive
                      ? 'var(--accent-tint)'
                      : isUnread
                        ? 'var(--bg-surface)'
                        : 'var(--bg-surface-2)',
                    boxShadow: isActive ? 'inset 0 0 0 1px var(--accent-border)' : undefined,
                  }}
                >
                  <div className="flex items-center gap-2">
                    <span style={{ color: isUnread ? 'var(--accent)' : 'var(--text-3)' }}>
                      <ChannelIndicator channel={channel} size={14} />
                    </span>
                    <span
                      className="truncate text-[12.5px]"
                      style={{
                        color: 'var(--text-1)',
                        fontWeight: isUnread ? 600 : 500,
                        flex: 1,
                      }}
                    >
                      <span className="me-1 font-normal" style={{ color: 'var(--text-3)' }}>
                        {latestIsOutgoing ? p.toRecipient : p.fromSender}:
                      </span>
                      {counterparty}
                    </span>
                    {isUnread && (
                      <span
                        className="h-1.5 w-1.5 rounded-full"
                        style={{ background: 'var(--accent)' }}
                        aria-label={p.metrics.unread}
                      />
                    )}
                    <span className="tabular-nums text-[10.5px] flex-shrink-0" style={{ color: 'var(--text-3)' }}>
                      {relativeTime(it.receivedAt)}
                    </span>
                  </div>
                  <p
                    className="mt-1 truncate text-[12.5px]"
                    style={{ color: 'var(--text-1)', fontWeight: isUnread ? 500 : 400 }}
                  >
                    {it.subject}
                  </p>
                  {it.latestMessagePreview && (
                    <p className="mt-0.5 truncate text-[11.5px]" style={{ color: 'var(--text-3)' }}>
                      {it.latestMessagePreview}
                    </p>
                  )}
                  <div className="mt-1 flex items-center gap-1.5 text-[10.5px]" style={{ color: 'var(--text-3)' }}>
                    {it.companyName && <span className="truncate">{it.companyName}</span>}
                    {it.companyName && it.assignedUser && <span>·</span>}
                    {it.assignedUser && <span className="truncate">{it.assignedUser}</span>}
                  </div>
                </Link>
              );
            })
          )}
        </div>

        {totalPages > 1 && (
          <footer
            className="flex items-center justify-between px-3 py-2 text-[11px]"
            style={{ borderTop: '1px solid var(--border-1)', color: 'var(--text-3)' }}
          >
            <span className="tabular-nums">
              {offset + 1}–{Math.min(offset + inbox.limit, inbox.total)} / {inbox.total}
            </span>
            <div className="inline-flex items-center gap-1">
              <PageLink
                page={currentPage - 1}
                disabled={currentPage <= 1}
                href={buildHref({ q, status, source, thread, page: currentPage - 1 })}
              >
                ‹
              </PageLink>
              <span className="px-2 tabular-nums">
                {currentPage} / {totalPages}
              </span>
              <PageLink
                page={currentPage + 1}
                disabled={currentPage >= totalPages}
                href={buildHref({ q, status, source, thread, page: currentPage + 1 })}
              >
                ›
              </PageLink>
            </div>
          </footer>
        )}
      </section>

      {/* ── Pane 3: Conversation ──────────────────────────────────── */}
      <section
        className={`${workspace ? 'flex overflow-y-auto xl:overflow-visible' : 'hidden lg:flex'} min-h-0 min-w-0 flex-1 flex-col`}
        style={{ background: 'var(--bg-canvas)' }}
      >
        {workspace ? (
          <>
            <div className="min-h-[20rem] flex-1 shrink-0 overflow-hidden xl:min-h-0 xl:shrink">
              <ConversationPane
                workspace={workspace}
                offerReviewCopy={p.supplierOfferReview}
                extractionCopy={p.extraction}
                locale={locale}
                canReviewSupplierOffers={supplierOfferReviewAllowed}
                canReadExtraction={extractionReadAllowed}
                canRunExtraction={extractionRunAllowed}
                canReviewExtraction={extractionReviewAllowed}
                canReadCompanies={extractionCompanyReadAllowed}
                attachmentsLabel={p.attachments}
                downloadAttachmentLabel={p.downloadAttachment}
                fromLabel={p.fromSender}
                toLabel={p.toRecipient}
                ccLabel={p.ccRecipient}
                backHref={listHref}
              />
            </div>
            <div className="max-h-[42vh] shrink-0 overflow-y-auto xl:hidden">{outcomePanel('narrow')}</div>
            <Composer
              key={workspace.thread.id}
              threadId={workspace.thread.id}
              threadSourceType={workspace.thread.sourceType}
              lang={locale}
              communication={{
                drafts: workspace.drafts ?? [],
                transports: workspace.transports ?? [],
                deliveryAttempts: workspace.deliveryAttempts ?? [],
              }}
              canSend={inboxWriteAllowed && communicationSendAllowed}
              canApprove={inboxWriteAllowed && communicationApproveAllowed}
              canUseAi={inboxWriteAllowed && aiDraftAllowed}
            />
          </>
        ) : (
          <div className="flex h-full items-center justify-center px-6">
            <div className="text-center">
              <svg
                width="48"
                height="48"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="mx-auto"
                style={{ color: 'var(--text-4)' }}
                aria-hidden
              >
                <rect x="3" y="5" width="18" height="14" rx="2" />
                <path d="M3 7l9 7 9-7" />
              </svg>
              <p className="mt-3 text-[13px]" style={{ color: 'var(--text-3)' }}>
                Select a thread to view the conversation
              </p>
              <p className="mt-1 text-[11.5px]" style={{ color: 'var(--text-4)' }}>
                {inbox.total} thread{inbox.total === 1 ? '' : 's'} in {status ? INBOX_THREAD_STATUS_LABEL[status] ?? status : 'this view'}
              </p>
              <p className="mt-3 text-[10.5px]" style={{ color: 'var(--text-4)' }}>
                Tip: <kbd className="rounded border px-1">j</kbd>/<kbd className="rounded border px-1">k</kbd> to navigate · <kbd className="rounded border px-1">r</kbd> reply · <kbd className="rounded border px-1">n</kbd> note · <kbd className="rounded border px-1">e</kbd> archive
              </p>
            </div>
          </div>
        )}
      </section>

      {/* ── Pane 4: Side rail ─────────────────────────────────────── */}
      {workspace && (
        <aside
          className="hidden flex-shrink-0 xl:block"
          style={{ width: 320 }}
        >
          <SideRail workspace={workspace} offerReviewCopy={p.supplierOfferReview} locale={locale} canReviewSupplierOffers={supplierOfferReviewAllowed} outcomePanel={outcomePanel('wide')} />
        </aside>
      )}
      </div>
    </main>
  );
}

function PageLink({
  page,
  disabled,
  href,
  children,
}: {
  page: number;
  disabled: boolean;
  href: string;
  children: React.ReactNode;
}) {
  if (disabled) {
    return (
      <span
        className="inline-flex h-6 w-6 items-center justify-center rounded text-[12px] opacity-40"
        aria-disabled
      >
        {children}
      </span>
    );
  }
  return (
    <Link
      href={href}
      scroll={false}
      className="inline-flex h-6 w-6 items-center justify-center rounded text-[12px] hover:bg-[var(--bg-hover)]"
      style={{ color: 'var(--text-2)' }}
      aria-label={`Page ${page}`}
    >
      {children}
    </Link>
  );
}
