import type { InboxThreadWorkspace } from "@/lib/domain";
import { ChannelIndicator, type Channel } from "@/components/pill";
import { ParseSupplierOfferButton } from "../[threadId]/parse-supplier-offer-button";
import type { Dict, Locale } from "@/lib/i18n";
import Link from "next/link";
import { EmailExtractionPanel } from "./email-extraction-panel";
import { canShowEmailExtraction } from "./email-extraction-visibility";

function sourceToChannel(source: string): Channel {
  const s = source.toLowerCase();
  if (s.includes("telegram")) return "telegram";
  if (s.includes("whatsapp")) return "whatsapp";
  if (s.includes("sms")) return "sms";
  if (s.includes("voice") || s.includes("phone")) return "voice";
  if (s.includes("web") || s.includes("chat")) return "web";
  return "email";
}

function formatFileSize(size: number, locale: Locale): string {
  if (size < 1024) return `${size} B`;
  const units = ["KB", "MB", "GB"];
  let value = size / 1024;
  let unit = units[0]!;
  for (let index = 1; value >= 1024 && index < units.length; index += 1) {
    value /= 1024;
    unit = units[index]!;
  }
  return `${new Intl.NumberFormat(
    locale === "he" ? "he-IL" : locale === "ru" ? "ru-RU" : "en-US",
    {
      maximumFractionDigits: value < 10 ? 1 : 0,
    },
  ).format(value)} ${unit}`;
}

export function MessageBubble({
  message,
  locale,
  attachmentsLabel,
  downloadLabel,
  fromLabel,
  toLabel,
  ccLabel,
}: {
  message: InboxThreadWorkspace["messages"][number];
  locale: Locale;
  attachmentsLabel: string;
  downloadLabel: string;
  fromLabel: string;
  toLabel: string;
  ccLabel: string;
}) {
  const time = new Date(message.receivedAt).toLocaleString("en-GB", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
  const attachmentList =
    message.attachments && message.attachments.length > 0 ? (
      <div
        className="mt-3 border-t border-border-1 pt-2.5"
        aria-label={attachmentsLabel}
      >
        <p className="mb-1.5 font-mono text-[10px] uppercase tracking-[0.16em] text-text-3">
          {attachmentsLabel} · {message.attachments.length}
        </p>
        <div className="grid gap-1.5">
          {message.attachments.map((attachment) => (
            <a
              key={attachment.id}
              href={`/api/proxy/attachments/${encodeURIComponent(attachment.id)}/download`}
              className="flex min-w-0 items-center gap-2 rounded-input border border-border-1 bg-surface px-2.5 py-2 text-start transition-colors hover:border-accent-border hover:bg-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              aria-label={`${downloadLabel}: ${attachment.fileName}`}
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                className="h-4 w-4 shrink-0 text-text-3"
              >
                <path d="M12 17V5" />
                <path d="m7 12 5 5 5-5" />
                <path d="M5 20h14" />
              </svg>
              <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-text-1">
                {attachment.fileName}
              </span>
              <span className="shrink-0 font-mono text-[10px] text-text-3">
                {formatFileSize(attachment.fileSize, locale)}
              </span>
            </a>
          ))}
        </div>
      </div>
    ) : null;

  if (message.direction === "note") {
    return (
      <div
        className="rounded-lg border px-4 py-3"
        style={{
          background: "var(--tone-warning-bg)",
          borderColor: "var(--tone-warning-bd)",
        }}
      >
        <div className="flex items-baseline justify-between gap-3">
          <p
            className="font-mono text-[10px] uppercase tracking-[0.18em]"
            style={{ color: "var(--tone-warning-fg)" }}
          >
            Internal note · {message.senderText}
          </p>
          <p
            className="text-[11px] opacity-80"
            style={{ color: "var(--tone-warning-fg)" }}
          >
            {time}
          </p>
        </div>
        <p
          className="mt-2 whitespace-pre-wrap break-words text-[13px] leading-6 [overflow-wrap:anywhere]"
          dir="auto"
          style={{ color: "var(--text-1)" }}
        >
          {message.bodyText}
        </p>
        {message.recipients &&
        (message.recipients.to.length > 0 ||
          message.recipients.cc.length > 0) ? (
          <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-2 text-[10.5px] text-text-3">
            {message.recipients.to.length > 0 ? (
              <>
                <dt>{toLabel}</dt>
                <dd className="break-all">
                  {message.recipients.to.join(", ")}
                </dd>
              </>
            ) : null}
            {message.recipients.cc.length > 0 ? (
              <>
                <dt>{ccLabel}</dt>
                <dd className="break-all">
                  {message.recipients.cc.join(", ")}
                </dd>
              </>
            ) : null}
          </dl>
        ) : null}
        {attachmentList}
      </div>
    );
  }

  const isOutgoing = message.direction === "outgoing";
  const to = message.recipients?.to ?? [];
  const cc = message.recipients?.cc ?? [];
  const primaryParty = isOutgoing ? to.join(", ") || "—" : message.senderText;
  return (
    <div
      className="flex min-w-0"
      style={{ justifyContent: isOutgoing ? "flex-end" : "flex-start" }}
    >
      <div
        className="min-w-0 max-w-[80%] overflow-hidden rounded-lg px-4 py-3"
        style={{
          background: isOutgoing ? "var(--accent-tint)" : "var(--bg-surface-2)",
          border: "1px solid var(--border-1)",
        }}
      >
        <div className="flex min-w-0 items-baseline justify-between gap-3">
          <p
            className="min-w-0 break-words text-[11.5px] font-medium [overflow-wrap:anywhere]"
            style={{ color: "var(--text-2)" }}
          >
            <span
              className="me-1.5 font-normal"
              style={{ color: "var(--text-3)" }}
            >
              {isOutgoing ? toLabel : fromLabel}:
            </span>
            {primaryParty}
          </p>
          <p
            className="shrink-0 text-[10.5px]"
            style={{ color: "var(--text-3)" }}
          >
            {time}
          </p>
        </div>
        {isOutgoing || (!isOutgoing && (to.length > 0 || cc.length > 0)) ? (
          <dl className="mt-1 grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-2 text-[10.5px] text-text-3">
            {isOutgoing ? (
              <>
                <dt>{fromLabel}</dt>
                <dd className="break-words [overflow-wrap:anywhere]">
                  {message.senderText}
                </dd>
              </>
            ) : null}
            {!isOutgoing && to.length > 0 ? (
              <>
                <dt>{toLabel}</dt>
                <dd className="break-words [overflow-wrap:anywhere]">
                  {to.join(", ")}
                </dd>
              </>
            ) : null}
            {cc.length > 0 ? (
              <>
                <dt>{ccLabel}</dt>
                <dd className="break-words [overflow-wrap:anywhere]">
                  {cc.join(", ")}
                </dd>
              </>
            ) : null}
          </dl>
        ) : null}
        <p
          className="mt-1.5 whitespace-pre-wrap break-words text-[13.5px] leading-6 [overflow-wrap:anywhere]"
          dir="auto"
          style={{ color: "var(--text-1)" }}
        >
          {message.bodyText}
        </p>
        {attachmentList}
      </div>
    </div>
  );
}

export function ConversationPane({
  workspace,
  offerReviewCopy,
  extractionCopy,
  locale,
  canReviewSupplierOffers,
  canReadExtraction,
  canRunExtraction,
  canReviewExtraction,
  canReadCompanies,
  attachmentsLabel,
  downloadAttachmentLabel,
  fromLabel,
  toLabel,
  ccLabel,
  backHref,
}: {
  workspace: InboxThreadWorkspace;
  offerReviewCopy: Dict["pages"]["inbox"]["supplierOfferReview"];
  extractionCopy: Dict["pages"]["inbox"]["extraction"];
  locale: Locale;
  canReviewSupplierOffers: boolean;
  canReadExtraction: boolean;
  canRunExtraction: boolean;
  canReviewExtraction: boolean;
  canReadCompanies: boolean;
  attachmentsLabel: string;
  downloadAttachmentLabel: string;
  fromLabel: string;
  toLabel: string;
  ccLabel: string;
  backHref: string;
}) {
  const channel = sourceToChannel(workspace.thread.sourceType);
  const latestMessage = workspace.messages.at(-1);
  const latestIsOutgoing = latestMessage?.direction === "outgoing";
  const latestCounterparty = latestIsOutgoing
    ? latestMessage.recipients?.to.join(", ") || "—"
    : latestMessage?.senderText || workspace.thread.senderText;

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Header */}
      <header
        className="flex flex-shrink-0 items-start justify-between gap-3 px-5 py-3"
        style={{
          borderBottom: "1px solid var(--border-1)",
          background: "var(--bg-surface)",
        }}
      >
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <Link
              href={backHref}
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-input border border-border-1 text-text-2 lg:hidden"
              aria-label="Back to Inbox"
            >
              ←
            </Link>
            <span style={{ color: "var(--text-2)" }}>
              <ChannelIndicator channel={channel} size={16} variant="brand" />
            </span>
            <h1
              className="truncate text-[15px] font-semibold tracking-tight"
              style={{ color: "var(--text-1)" }}
            >
              {workspace.thread.subject || "(no subject)"}
            </h1>
          </div>
          <p
            className="mt-0.5 truncate text-[12px]"
            style={{ color: "var(--text-3)" }}
          >
            {latestIsOutgoing ? toLabel : fromLabel}: {latestCounterparty}
            {workspace.thread.companyName && (
              <>
                <span className="mx-2">·</span>
                {workspace.thread.companyName}
              </>
            )}
          </p>
        </div>
        <div className="flex flex-shrink-0 items-center gap-2">
          {canReviewSupplierOffers &&
          workspace.thread.sourceType.toLowerCase().includes("email") ? (
            <div className="xl:hidden">
              <ParseSupplierOfferButton
                threadId={workspace.thread.id}
                copy={offerReviewCopy}
                locale={locale}
                compact
              />
            </div>
          ) : null}
        </div>
      </header>

      {/* Messages */}
      <div
        className="min-h-0 flex-1 overflow-y-auto px-5 py-4"
        style={{ background: "var(--bg-canvas)" }}
      >
        <div className="mx-auto flex max-w-3xl flex-col gap-3">
          {workspace.messages.length === 0 ? (
            <p
              className="text-center text-[12.5px]"
              style={{ color: "var(--text-3)" }}
            >
              No messages in this thread yet.
            </p>
          ) : (
            workspace.messages.map((m) => (
              <div key={m.id} className="min-w-0">
                <MessageBubble
                  message={m}
                  locale={locale}
                  attachmentsLabel={attachmentsLabel}
                  downloadLabel={downloadAttachmentLabel}
                  fromLabel={fromLabel}
                  toLabel={toLabel}
                  ccLabel={ccLabel}
                />
                {canShowEmailExtraction(
                  workspace.thread.sourceType,
                  m.direction,
                  canReadExtraction,
                ) ? (
                  <EmailExtractionPanel
                    threadId={workspace.thread.id}
                    messageId={m.id}
                    copy={extractionCopy}
                    canRun={canRunExtraction}
                    canReview={canReviewExtraction}
                    canReadCompanies={canReadCompanies}
                    senderText={m.senderText}
                  />
                ) : null}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
