"use client";

import { requestQuantityCopy } from '@/lib/request-quantity';

import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { useRouter } from "next/navigation";
import {
  AutocompleteSelect,
  type AutocompleteOption,
} from "@/components/autocomplete-select";
import { useLocale } from "@/components/providers";
import { decideDialogFocusAction } from "@/components/compose-email-focus";
import {
  RFQ_INTAKE_COPY,
  draftPersistenceMarker,
  isDraftPersistenceReady,
  localizeIntakeIssue,
  ownedDraftEnvelope,
  readOwnedDraftFromStorage,
  rfqAttachmentUploadFailure,
  rfqDraftStorageKey,
  roleLabel,
  type DraftOwner,
} from "./rfq-intake-ui";
import {
  applyRfqProductSelection,
  mapRfqProductSearchResponse,
} from "./rfq-product-search";
import {
  hasIncompleteRfqIncotermPair,
  INCOTERMS_2020_CODES,
} from "./rfq-incoterms";

type IntakeMode = "phone" | "email";

/** Channels an operator can pick when entering a request by hand (BUG-208). */
type ManualSourceChannel = "phone" | "email" | "offline";

interface DraftLine {
  id: string;
  requestedText: string;
  productId: string;
  quantity: string;
  uom: string;
  targetPrice: string;
  requestedDueDate: string;
}

interface IntakeDraft {
  sourceNotes: string;
  requesterCompanyId: string;
  requesterCompanyName: string;
  requesterContactId: string;
  requesterContactName: string;
  responsibleUserId: string;
  responsibleUserName: string;
  responsibleRoleCode: string;
  nextAction: string;
  targetResponseAt: string;
  incotermCode: string;
  incotermPlace: string;
  waitingPartyType: string;
  waitingPartyId: string;
  waitingPartyName: string;
  waitingReason: string;
  lines: DraftLine[];
}

interface IntakeIssue {
  field: string;
  code?: string;
  message: string;
}

interface PreviewResponse {
  status: "ready" | "needs_clarification";
  draft?: Partial<IntakeDraft> & { lines?: Array<Partial<DraftLine>> };
  issues?: IntakeIssue[];
}

interface StoredDraft {
  submissionId: string;
  draft: IntakeDraft;
  createdRfqId: string | null;
  pendingAttachmentNames: string[];
}

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(",");

function focusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
  ).filter((element) => !element.hidden && !element.closest("[hidden]"));
}

function meaningfulDraft(
  draft: IntakeDraft,
  pendingAttachmentNames: string[],
): boolean {
  return Boolean(
    draft.sourceNotes.trim() ||
    draft.requesterCompanyId ||
    draft.requesterContactId ||
    draft.responsibleUserId ||
    draft.nextAction.trim() ||
    draft.targetResponseAt ||
    draft.incotermCode ||
    draft.incotermPlace.trim() ||
    draft.waitingPartyType ||
    draft.waitingReason.trim() ||
    pendingAttachmentNames.length ||
    draft.lines.some(
      (line) => line.requestedText.trim() || line.quantity.trim(),
    ),
  );
}

function removeStoredDraft(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    // Storage may be unavailable in hardened/private browser contexts.
  }
}

function AsyncError({
  message,
  retryLabel,
  onRetry,
}: {
  message: string;
  retryLabel: string;
  onRetry: () => void;
}) {
  return (
    <div
      role="alert"
      className="flex items-center justify-between gap-3 rounded-input border border-tone-critical-bd bg-tone-critical-bg p-3 text-xs text-tone-critical-fg"
    >
      <p>{message}</p>
      <button
        type="button"
        onClick={onRetry}
        className="shrink-0 rounded-button border border-tone-critical-bd px-3 py-1.5 font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border"
      >
        {retryLabel}
      </button>
    </div>
  );
}

interface UserOption extends AutocompleteOption {
  roles: string[];
}

function uuid(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `rfq-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

async function attachmentKey(
  submissionId: string,
  file: File,
): Promise<string> {
  if (typeof crypto !== "undefined" && crypto.subtle) {
    const digest = await crypto.subtle.digest(
      "SHA-256",
      await file.arrayBuffer(),
    );
    const hash = Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
    return `${submissionId}:attachment:${hash}`;
  }
  return `${submissionId}:attachment:${file.name.slice(0, 48)}:${file.size}:${file.lastModified}`;
}

async function getJson(path: string): Promise<unknown> {
  const response = await fetch(path, { credentials: "include" });
  if (!response.ok) throw new Error(`${path} returned HTTP ${response.status}`);
  return response.json();
}

function blankLine(): DraftLine {
  return {
    id: uuid(),
    requestedText: "",
    productId: "",
    quantity: "",
    uom: "pcs",
    targetPrice: "",
    requestedDueDate: "",
  };
}

function emptyDraft(): IntakeDraft {
  return {
    sourceNotes: "",
    requesterCompanyId: "",
    requesterCompanyName: "",
    requesterContactId: "",
    requesterContactName: "",
    responsibleUserId: "",
    responsibleUserName: "",
    responsibleRoleCode: "",
    nextAction: "",
    targetResponseAt: "",
    incotermCode: "",
    incotermPlace: "",
    waitingPartyType: "",
    waitingPartyId: "",
    waitingPartyName: "",
    waitingReason: "",
    lines: [blankLine()],
  };
}

function normalizeDraft(value: PreviewResponse["draft"]): IntakeDraft {
  const base = emptyDraft();
  if (!value) return base;
  return {
    ...base,
    ...value,
    incotermCode: value.incotermCode ?? base.incotermCode,
    incotermPlace: value.incotermPlace ?? base.incotermPlace,
    lines: value.lines?.length
      ? value.lines.map((line) => ({
          ...blankLine(),
          ...line,
          id: line.id || uuid(),
        }))
      : base.lines,
  };
}

function jsonOptions(value: unknown): AutocompleteOption[] {
  const items =
    (value as { items?: Array<Record<string, unknown>> })?.items ?? [];
  return items
    .map((item) => ({
      value: String(item.id ?? ""),
      label: String(
        item.displayName ??
          item.fullName ??
          item.defaultName ??
          item.name ??
          item.login ??
          "",
      ),
      secondary: item.login ? String(item.login) : undefined,
    }))
    .filter((item) => item.value && item.label);
}

function userOptions(value: unknown): UserOption[] {
  const items =
    (value as { items?: Array<Record<string, unknown>> })?.items ?? [];
  return items
    .map((item) => ({
      value: String(item.id ?? ""),
      label: String(item.displayName ?? item.login ?? ""),
      secondary: item.login ? String(item.login) : undefined,
      roles: Array.isArray(item.roles)
        ? item.roles.filter((role): role is string => typeof role === "string")
        : [],
    }))
    .filter((item) => item.value && item.label);
}

function preferredRole(roles: string[]): string {
  return (
    ["sales_manager", "commercial_director", "director", "system_admin"].find(
      (role) => roles.includes(role),
    ) ??
    roles[0] ??
    ""
  );
}

export function RfqIntakeLauncher({
  mode,
  threadId,
  buttonLabel,
  buttonClassName,
  prefillCompanyId,
  prefillCompanyName,
  autoOpen,
}: {
  mode: IntakeMode;
  threadId?: string;
  buttonLabel?: string;
  buttonClassName?: string;
  prefillCompanyId?: string;
  prefillCompanyName?: string;
  autoOpen?: boolean;
}) {
  const router = useRouter();
  const { locale } = useLocale();
  const copy = RFQ_INTAKE_COPY[locale];
  const [sourceChannel, setSourceChannel] = useState<ManualSourceChannel>(
    mode === "email" ? "email" : "phone",
  );
  const idPrefix = useId().replace(/:/g, "");
  const triggerRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const sourceNotesRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const restoreFocusRef = useRef(false);
  const contactsRunRef = useRef(0);
  const [draftOwner, setDraftOwner] = useState<DraftOwner | null>(null);
  const sourceIdentity = threadId ?? prefillCompanyId ?? "new";
  const storageKey = draftOwner
    ? rfqDraftStorageKey(draftOwner, mode, sourceIdentity)
    : null;
  const legacyStorageKey = `toplegen:rfq-intake:draft:${mode}:${sourceIdentity}`;
  const [open, setOpen] = useState(autoOpen ?? false);
  const [hydrated, setHydrated] = useState(false);
  const [draftReady, setDraftReady] = useState(mode === "phone");
  const [submissionId, setSubmissionId] = useState(uuid);
  const [draft, setDraft] = useState<IntakeDraft>(emptyDraft);
  const [companies, setCompanies] = useState<AutocompleteOption[]>([]);
  const [contacts, setContacts] = useState<AutocompleteOption[]>([]);
  const [users, setUsers] = useState<UserOption[]>([]);
  const [serverIssues, setServerIssues] = useState<IntakeIssue[]>([]);
  const [files, setFiles] = useState<File[]>([]);
  const [pendingAttachmentNames, setPendingAttachmentNames] = useState<
    string[]
  >([]);
  const [createdRfqId, setCreatedRfqId] = useState<string | null>(null);
  const [referenceLoading, setReferenceLoading] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [contactsLoading, setContactsLoading] = useState(false);
  const [identityLoading, setIdentityLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [identityError, setIdentityError] = useState<string | null>(null);
  const [referenceError, setReferenceError] = useState<string | null>(null);
  const [contactsError, setContactsError] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [storageError, setStorageError] = useState<string | null>(null);
  const [storageSaving, setStorageSaving] = useState(false);
  const [savedDraftMarker, setSavedDraftMarker] = useState<string | null>(null);
  const [saveAttempt, setSaveAttempt] = useState(0);

  const persistedDraft = useMemo<StoredDraft>(
    () => ({
      submissionId,
      draft,
      createdRfqId,
      pendingAttachmentNames: files.length
        ? files.map((file) => file.name)
        : pendingAttachmentNames,
    }),
    [createdRfqId, draft, files, pendingAttachmentNames, submissionId],
  );
  const currentDraftMarker = useMemo(
    () =>
      storageKey ? draftPersistenceMarker(storageKey, persistedDraft) : null,
    [persistedDraft, storageKey],
  );
  const draftPersistenceReady = isDraftPersistenceReady(
    currentDraftMarker,
    savedDraftMarker,
    Boolean(storageError),
  );

  const loadIdentity = useCallback(async () => {
    setIdentityLoading(true);
    setIdentityError(null);
    try {
      const response = await fetch("/api/proxy/auth/me", {
        credentials: "include",
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const body = (await response.json()) as {
        user?: { id?: string; tenantId?: string };
      };
      if (!body.user?.id || !body.user.tenantId)
        throw new Error("Identity is incomplete");
      setDraftOwner({ tenantId: body.user.tenantId, userId: body.user.id });
    } catch {
      setDraftOwner(null);
      setIdentityError(copy.identityLoadFailed);
    } finally {
      setIdentityLoading(false);
    }
  }, [copy.identityLoadFailed]);

  useEffect(() => {
    void loadIdentity();
  }, [loadIdentity]);

  useEffect(() => {
    if (!draftOwner || !storageKey) return;
    setHydrated(false);
    setSavedDraftMarker(null);
    setStorageError(null);
    try {
      removeStoredDraft(legacyStorageKey);
      const stored = readOwnedDraftFromStorage<StoredDraft>(
        localStorage,
        storageKey,
        draftOwner,
      );
      if (stored) {
        setSubmissionId(stored.submissionId || uuid());
        setDraft(normalizeDraft(stored.draft));
        setCreatedRfqId(stored.createdRfqId ?? null);
        setPendingAttachmentNames(stored.pendingAttachmentNames ?? []);
        setDraftReady(true);
        setOpen(true);
      } else if (prefillCompanyId) {
        setDraft((current) => ({
          ...current,
          requesterCompanyId: prefillCompanyId,
          requesterCompanyName: prefillCompanyName ?? "",
        }));
      }
    } catch {
      removeStoredDraft(storageKey);
    } finally {
      setHydrated(true);
    }
  }, [
    draftOwner,
    legacyStorageKey,
    prefillCompanyId,
    prefillCompanyName,
    storageKey,
  ]);

  useEffect(() => {
    if (
      !draftOwner ||
      !storageKey ||
      !currentDraftMarker ||
      !hydrated ||
      !open ||
      !draftReady
    )
      return;
    setStorageSaving(true);
    try {
      localStorage.setItem(
        storageKey,
        JSON.stringify(ownedDraftEnvelope(draftOwner, persistedDraft)),
      );
      setSavedDraftMarker(currentDraftMarker);
      setStorageError(null);
    } catch {
      setSavedDraftMarker(null);
      setStorageError(copy.draftSaveFailed);
    } finally {
      setStorageSaving(false);
    }
  }, [
    copy.draftSaveFailed,
    currentDraftMarker,
    draftOwner,
    draftReady,
    hydrated,
    open,
    persistedDraft,
    saveAttempt,
    storageKey,
  ]);

  const loadReferences = useCallback(async () => {
    setReferenceLoading(true);
    setReferenceError(null);
    try {
      const [companyData, userData] = await Promise.all([
        getJson("/api/proxy/companies?roles=customer&limit=200&offset=0"),
        getJson("/api/proxy/tasks/assignees"),
      ]);
      setCompanies(jsonOptions(companyData));
      setUsers(userOptions(userData));
    } catch {
      setReferenceError(copy.referenceLoadFailed);
    } finally {
      setReferenceLoading(false);
    }
  }, [copy.referenceLoadFailed]);

  useEffect(() => {
    if (!open) return;
    void loadReferences();
  }, [loadReferences, open]);

  const loadContacts = useCallback(
    async (companyId: string) => {
      const run = contactsRunRef.current + 1;
      contactsRunRef.current = run;
      setContactsLoading(true);
      setContactsError(null);
      try {
        const response = await fetch(
          `/api/proxy/companies/${companyId}/contacts`,
          { credentials: "include" },
        );
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json();
        if (contactsRunRef.current === run) setContacts(jsonOptions(data));
      } catch {
        if (contactsRunRef.current === run)
          setContactsError(copy.contactsLoadFailed);
      } finally {
        if (contactsRunRef.current === run) setContactsLoading(false);
      }
    },
    [copy.contactsLoadFailed],
  );

  useEffect(() => {
    if (!open || !draft.requesterCompanyId) {
      contactsRunRef.current += 1;
      setContacts([]);
      setContactsLoading(false);
      setContactsError(null);
      return;
    }
    void loadContacts(draft.requesterCompanyId);
  }, [draft.requesterCompanyId, loadContacts, open]);

  const loadPreview = useCallback(async () => {
    if (mode !== "email" || !threadId) return;
    setPreviewLoading(true);
    setPreviewError(null);
    try {
      const response = await fetch(
        `/api/proxy/rfqs/from-thread/${threadId}/preview`,
        {
          method: "POST",
          credentials: "include",
        },
      );
      const body = (await response.json()) as PreviewResponse;
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      setDraft(normalizeDraft(body.draft));
      setServerIssues(body.issues ?? []);
      setDraftReady(true);
    } catch {
      setPreviewError(copy.previewLoadFailed);
    } finally {
      setPreviewLoading(false);
    }
  }, [copy.previewLoadFailed, mode, threadId]);

  useEffect(() => {
    if (
      !open ||
      !hydrated ||
      !draftOwner ||
      mode !== "email" ||
      !threadId ||
      draftReady
    )
      return;
    void loadPreview();
  }, [draftOwner, draftReady, hydrated, loadPreview, mode, open, threadId]);

  const restoredAttachmentsMissing =
    files.length === 0 && pendingAttachmentNames.length > 0;

  const blockingIssues = useMemo(() => {
    const issues: IntakeIssue[] = [];
    if (!draft.sourceNotes.trim())
      issues.push({ field: "sourceNotes", code: "REQUIRED", message: "" });
    if (!draft.requesterCompanyId)
      issues.push({
        field: "requesterCompanyId",
        code: "REQUIRED",
        message: "",
      });
    if (!draft.requesterContactId)
      issues.push({
        field: "requesterContactId",
        code: "REQUIRED",
        message: "",
      });
    if (!draft.responsibleUserId)
      issues.push({
        field: "responsibleUserId",
        code: "REQUIRED",
        message: "",
      });
    if (!draft.responsibleRoleCode)
      issues.push({
        field: "responsibleRoleCode",
        code: "REQUIRED",
        message: "",
      });
    if (!draft.nextAction.trim())
      issues.push({ field: "nextAction", code: "REQUIRED", message: "" });
    if (
      hasIncompleteRfqIncotermPair(draft.incotermCode, draft.incotermPlace)
    ) {
      issues.push({
        field: draft.incotermCode ? "incotermPlace" : "incotermCode",
        code: "INCOTERM_PAIR_REQUIRED",
        message: "",
      });
    }
    if (draft.waitingPartyType && !draft.waitingReason.trim()) {
      issues.push({
        field: "waitingReason",
        code: "WAITING_CONTEXT_INCOMPLETE",
        message: "",
      });
    }
    draft.lines.forEach((line, index) => {
      if (!line.requestedText.trim())
        issues.push({
          field: `lines[${index}].requestedText`,
          code: "REQUIRED",
          message: "",
        });
      const quantity = Number(line.quantity);
      if (line.quantity.trim() && (!Number.isFinite(quantity) || quantity <= 0))
        issues.push({
          field: `lines[${index}].quantity`,
          code: "POSITIVE_FINITE_REQUIRED",
          message: "",
        });
      if (!line.uom.trim())
        issues.push({
          field: `lines[${index}].uom`,
          code: "REQUIRED",
          message: "",
        });
    });
    if (restoredAttachmentsMissing)
      issues.push({ field: "attachments", code: "REQUIRED", message: "" });
    return issues;
  }, [draft, restoredAttachmentsMissing]);

  const responsibleRoleOptions = useMemo(() => {
    const roles =
      users.find((user) => user.value === draft.responsibleUserId)?.roles ?? [];
    if (
      draft.responsibleRoleCode &&
      !roles.includes(draft.responsibleRoleCode)
    ) {
      return [draft.responsibleRoleCode, ...roles];
    }
    return roles;
  }, [draft.responsibleRoleCode, draft.responsibleUserId, users]);

  const shownIssues = (
    blockingIssues.length ? blockingIssues : serverIssues
  ).map((issue) => ({
    ...issue,
    message:
      issue.field === "attachments"
        ? copy.reselectAttachments
        : localizeIntakeIssue(copy, issue),
  }));
  const loading = identityLoading || referenceLoading || previewLoading;

  function fieldDomId(field: string): string {
    const line = field.match(
      /lines\[(\d+)]\.(requestedText|productId|quantity|uom)/,
    );
    if (line)
      return `${idPrefix}-line-${line[1]}-${line[2] === "productId" ? "requestedText" : line[2]}`;
    const canonicalField = field === "source" ? "sourceNotes" : field;
    return `${idPrefix}-${canonicalField}`;
  }

  function issueFor(field: string): IntakeIssue | undefined {
    return shownIssues.find((issue) => issue.field === field);
  }

  function focusFirstInvalid(): void {
    const first = blockingIssues[0];
    if (!first) return;
    const target = document.getElementById(fieldDomId(first.field));
    target?.focus();
  }

  function updateLine(id: string, patch: Partial<DraftLine>) {
    setDraft((current) => ({
      ...current,
      lines: current.lines.map((line) =>
        line.id === id ? { ...line, ...patch } : line,
      ),
    }));
  }

  function clearFinishedDraft() {
    // Close before the next persistence effect can recreate the completed draft.
    setOpen(false);
    if (storageKey) removeStoredDraft(storageKey);
    setDraft({
      ...emptyDraft(),
      requesterCompanyId: prefillCompanyId ?? "",
      requesterCompanyName: prefillCompanyName ?? "",
    });
    setSubmissionId(uuid());
    setSourceChannel(mode === "email" ? "email" : "phone");
    setFiles([]);
    setPendingAttachmentNames([]);
    setCreatedRfqId(null);
    setServerIssues([]);
    setError(null);
    setSavedDraftMarker(null);
    setStorageError(null);
    setDraftReady(mode === "phone");
    setPreviewError(null);
    restoreFocusRef.current = true;
  }

  function discard() {
    if (
      meaningfulDraft(draft, pendingAttachmentNames) &&
      !window.confirm(copy.discardConfirm)
    )
      return;
    clearFinishedDraft();
  }

  function retryDraftSave() {
    setStorageError(null);
    setSavedDraftMarker(null);
    setSaveAttempt((attempt) => attempt + 1);
  }

  async function uploadAttachments(rfqId: string): Promise<void> {
    if (files.length === 0 && pendingAttachmentNames.length > 0) {
      fileInputRef.current?.focus();
      throw new Error(copy.reselectAttachments);
    }
    for (const file of files) {
      const idempotencyKey = await attachmentKey(submissionId, file);
      const form = new FormData();
      form.set("file", file);
      form.set("entityType", "rfq");
      form.set("entityId", rfqId);
      form.set("category", "specification");
      const response = await fetch("/api/proxy/attachments/upload", {
        method: "POST",
        credentials: "include",
        headers: {
          "Idempotency-Key": idempotencyKey,
        },
        body: form,
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(
          rfqAttachmentUploadFailure(response.status, body, copy),
        );
      }
    }
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draftPersistenceReady) return;
    if (blockingIssues.length) {
      focusFirstInvalid();
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      let rfqId = createdRfqId;
      if (!rfqId) {
        const command = {
          ...draft,
          sourceNotes: draft.sourceNotes.trim(),
          // Ignored by the from-thread endpoint, which knows its own channel.
          sourceChannel,
          requesterContactId: draft.requesterContactId || undefined,
          targetResponseAt: draft.targetResponseAt || undefined,
          waitingPartyType: draft.waitingPartyType || undefined,
          waitingPartyId: draft.waitingPartyId || undefined,
          waitingPartyName: draft.waitingPartyName || undefined,
          waitingReason: draft.waitingReason || undefined,
          lines: draft.lines.map((line) => ({
            requestedText: line.requestedText.trim(),
            productId: line.productId || undefined,
            quantity: line.quantity.trim() ? Number(line.quantity) : null,
            uom: line.uom,
            targetPrice: line.targetPrice || undefined,
            requestedDueDate: line.requestedDueDate || undefined,
          })),
        };
        const path =
          mode === "phone"
            ? "/api/proxy/rfqs/intake/phone"
            : `/api/proxy/rfqs/from-thread/${threadId}/confirm`;
        const response = await fetch(path, {
          method: "POST",
          credentials: "include",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": submissionId,
          },
          body: JSON.stringify(command),
        });
        const body = (await response.json().catch(() => ({}))) as {
          rfq?: { id?: string };
          rfqId?: string;
          id?: string;
          issues?: IntakeIssue[];
          message?: string;
        };
        if (!response.ok) {
          if (body.issues?.length) {
            setServerIssues(body.issues);
            const firstIssue = body.issues[0];
            if (firstIssue) {
              window.requestAnimationFrame(() => {
                document.getElementById(fieldDomId(firstIssue.field))?.focus();
              });
            }
          }
          throw new Error(`${copy.submissionFailed} (${response.status})`);
        }
        rfqId = body.rfq?.id ?? body.rfqId ?? body.id ?? null;
        if (!rfqId) throw new Error(copy.createdIdMissing);
        setCreatedRfqId(rfqId);
      }

      await uploadAttachments(rfqId);
      clearFinishedDraft();
      router.push(`/app/rfqs/${rfqId}`);
      router.refresh();
    } catch (cause) {
      const detail =
        cause instanceof TypeError
          ? copy.responseMissing
          : cause instanceof Error
            ? cause.message
            : copy.responseMissing;
      setError(
        detail.startsWith(copy.submissionFailed)
          ? detail
          : `${copy.submissionFailed}: ${detail}`,
      );
    } finally {
      setSubmitting(false);
    }
  }

  const closeDialog = useCallback(() => {
    restoreFocusRef.current = true;
    setOpen(false);
  }, []);

  const openDialog = useCallback(() => {
    restoreFocusRef.current = true;
    setOpen(true);
  }, []);

  useEffect(() => {
    if (open) {
      const previousOverflow = document.body.style.overflow;
      document.body.style.overflow = "hidden";
      const frame = window.requestAnimationFrame(() => {
        (
          sourceNotesRef.current ??
          titleRef.current ??
          dialogRef.current
        )?.focus();
      });
      return () => {
        window.cancelAnimationFrame(frame);
        document.body.style.overflow = previousOverflow;
      };
    }
    if (!restoreFocusRef.current) return undefined;
    const frame = window.requestAnimationFrame(() => {
      triggerRef.current?.focus();
      restoreFocusRef.current = false;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open]);

  function handleDialogKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    const focusable = focusableElements(event.currentTarget);
    const active =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    const action = decideDialogFocusAction(
      {
        key: event.key,
        shiftKey: event.shiftKey,
        altKey: event.altKey,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
      },
      {
        activeIndex: active ? focusable.indexOf(active) : -1,
        focusableCount: focusable.length,
      },
    );
    if (!action) return;
    event.preventDefault();
    if (action.type === "close") {
      closeDialog();
      return;
    }
    const target =
      action.nextIndex >= 0 ? focusable[action.nextIndex] : dialogRef.current;
    target?.focus();
  }

  return (
    <>
      {!open && (
        <button
          ref={triggerRef}
          type="button"
          onClick={openDialog}
          aria-haspopup="dialog"
          aria-expanded="false"
          className={
            buttonClassName ??
            "rounded-button bg-accent px-4 py-2 text-sm font-medium text-text-inverse hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border"
          }
        >
          {buttonLabel ?? (mode === "phone" ? copy.newRfq : copy.reviewCreate)}
        </button>
      )}
      {open && (
        <div
          ref={dialogRef}
          className="fixed inset-0 z-[100] flex items-start justify-center overflow-y-auto bg-black/45 px-3 py-6 sm:px-6"
          role="dialog"
          aria-modal="true"
          aria-labelledby={`${idPrefix}-title`}
          aria-describedby={`${idPrefix}-description`}
          aria-busy={loading || contactsLoading || storageSaving || submitting}
          tabIndex={-1}
          onKeyDown={handleDialogKeyDown}
        >
          <form
            aria-label={copy.formLabel}
            onSubmit={submit}
            className="w-full max-w-5xl rounded-card border border-border-1 bg-surface shadow-pop"
          >
            <header className="flex items-start justify-between gap-4 border-b border-border-1 px-5 py-4">
              <div className="min-w-0">
                <p className="text-xs font-medium text-text-3">
                  {mode === "phone" ? copy.phoneIntake : copy.emailReview}
                </p>
                <h2
                  ref={titleRef}
                  id={`${idPrefix}-title`}
                  tabIndex={-1}
                  className="mt-1 text-xl font-semibold text-text-1 text-balance"
                >
                  {copy.heading}
                </h2>
                <p
                  id={`${idPrefix}-description`}
                  className="mt-1 max-w-[70ch] text-sm text-text-2 text-pretty"
                >
                  {copy.subtitle}
                </p>
              </div>
              <button
                type="button"
                onClick={closeDialog}
                className="shrink-0 rounded-button px-3 py-2 text-sm text-text-2 hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border"
                aria-label={`${copy.close}: ${copy.dialogLabel}`}
              >
                {copy.close}
              </button>
            </header>

            <div className="grid gap-5 p-5 lg:grid-cols-[minmax(0,1fr)_280px]">
              <div className="space-y-5">
                <section className="grid gap-3 rounded-card border border-border-1 bg-surface-2 p-4 sm:grid-cols-2">
                  <label className="text-xs font-medium text-text-2">
                    {copy.source}
                    {/* BUG-208: manual intake was locked to Phone, so a request
                        that arrived by email was filed as a phone lead. From a
                        thread the channel is a fact, not a choice, so it stays
                        fixed there. */}
                    <select
                      value={mode === "email" ? "email" : sourceChannel}
                      disabled={mode === "email"}
                      onChange={(event) =>
                        setSourceChannel(
                          event.target.value as ManualSourceChannel,
                        )
                      }
                      className="mt-1 h-10 w-full rounded-input border border-border-1 bg-surface px-3 text-sm text-text-1 disabled:opacity-70"
                    >
                      <option value="phone">{copy.phone}</option>
                      <option value="email">{copy.email}</option>
                      {mode !== "email" && (
                        <option value="offline">{copy.offline}</option>
                      )}
                    </select>
                  </label>
                  <label
                    htmlFor={fieldDomId("sourceNotes")}
                    className="sm:col-span-2 text-xs font-medium text-text-2"
                  >
                    {copy.sourceNote}
                    <textarea
                      ref={sourceNotesRef}
                      id={fieldDomId("sourceNotes")}
                      value={draft.sourceNotes}
                      onChange={(e) =>
                        setDraft((current) => ({
                          ...current,
                          sourceNotes: e.target.value,
                        }))
                      }
                      rows={3}
                      required
                      aria-invalid={Boolean(
                        issueFor("sourceNotes") ?? issueFor("source"),
                      )}
                      aria-describedby={
                        (issueFor("sourceNotes") ?? issueFor("source"))
                          ? `${fieldDomId((issueFor("sourceNotes") ?? issueFor("source"))!.field)}-error`
                          : undefined
                      }
                      className="mt-1 w-full rounded-input border border-border-1 bg-surface px-3 py-2 text-sm text-text-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border"
                      placeholder={copy.sourcePlaceholder}
                    />
                  </label>
                </section>

                <section className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label
                      htmlFor={fieldDomId("requesterCompanyId")}
                      className="text-xs font-medium text-text-2"
                    >
                      {copy.company}
                    </label>
                    <AutocompleteSelect
                      inputId={fieldDomId("requesterCompanyId")}
                      options={companies}
                      value={draft.requesterCompanyId}
                      onChange={(value, label) => {
                        setContacts([]);
                        setDraft((current) => ({
                          ...current,
                          requesterCompanyId: value,
                          requesterCompanyName: label,
                          requesterContactId: "",
                          requesterContactName: "",
                        }));
                      }}
                      disabled={referenceLoading}
                      required
                      ariaInvalid={Boolean(issueFor("requesterCompanyId"))}
                      ariaDescribedBy={
                        issueFor("requesterCompanyId")
                          ? `${fieldDomId("requesterCompanyId")}-error`
                          : undefined
                      }
                      placeholder={
                        referenceLoading
                          ? copy.loadingCompanies
                          : copy.searchCompanies
                      }
                      clearLabel={copy.clearSelection}
                      loadingLabel={copy.loading}
                      noResultsLabel={copy.noResults}
                      typeToSearchLabel={copy.typeToSearch}
                      moreResultsLabel={copy.moreResults}
                    />
                  </div>
                  <div>
                    <label
                      htmlFor={fieldDomId("requesterContactId")}
                      className="text-xs font-medium text-text-2"
                    >
                      {copy.contact}
                    </label>
                    <AutocompleteSelect
                      inputId={fieldDomId("requesterContactId")}
                      options={contacts}
                      value={draft.requesterContactId}
                      onChange={(value, label) =>
                        setDraft((current) => ({
                          ...current,
                          requesterContactId: value,
                          requesterContactName: label,
                        }))
                      }
                      disabled={!draft.requesterCompanyId || contactsLoading}
                      required
                      ariaInvalid={Boolean(issueFor("requesterContactId"))}
                      ariaDescribedBy={
                        issueFor("requesterContactId")
                          ? `${fieldDomId("requesterContactId")}-error`
                          : undefined
                      }
                      placeholder={
                        draft.requesterCompanyId
                          ? contactsLoading
                            ? copy.loadingContacts
                            : copy.searchContacts
                          : copy.selectCompanyFirst
                      }
                      clearLabel={copy.clearSelection}
                      loadingLabel={copy.loading}
                      noResultsLabel={copy.noResults}
                      typeToSearchLabel={copy.typeToSearch}
                      moreResultsLabel={copy.moreResults}
                    />
                  </div>
                </section>

                <section className="space-y-3" aria-label={copy.requestedLines}>
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <h3 className="text-sm font-semibold text-text-1">
                        {copy.requestedLines}
                      </h3>
                      <p className="text-xs text-text-3 text-pretty">
                        {copy.requestedLinesHint}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        setDraft((current) => ({
                          ...current,
                          lines: [...current.lines, blankLine()],
                        }))
                      }
                      className="shrink-0 rounded-button border border-border-1 px-3 py-2 text-xs font-medium text-text-2 hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border"
                    >
                      {copy.addLine}
                    </button>
                  </div>
                  {draft.lines.map((line, index) => (
                    <fieldset
                      key={line.id}
                      aria-label={copy.lineLabel(index + 1)}
                      className="grid gap-3 rounded-card border border-border-1 p-4 sm:grid-cols-[minmax(0,2fr)_110px_120px_auto]"
                    >
                      <label
                        htmlFor={fieldDomId(`lines[${index}].requestedText`)}
                        className="text-xs font-medium text-text-2"
                      >
                        {copy.productRequest}
                        <AutocompleteSelect
                          inputId={fieldDomId(`lines[${index}].requestedText`)}
                          endpoint="/api/proxy/products?limit=20&offset=0"
                          mapResponse={mapRfqProductSearchResponse}
                          value={line.productId}
                          textValue={line.requestedText}
                          selectedOption={
                            line.productId
                              ? {
                                  value: line.productId,
                                  label: line.requestedText,
                                }
                              : null
                          }
                          onTextChange={(requestedText) =>
                            updateLine(line.id, {
                              requestedText,
                              productId: "",
                            })
                          }
                          onChange={(productId, requestedText) =>
                            updateLine(
                              line.id,
                              productId
                                ? applyRfqProductSelection({
                                    value: productId,
                                    label: requestedText,
                                  })
                                : { productId: "", requestedText: "" },
                            )
                          }
                          placeholder={copy.typeToSearch}
                          clearLabel={copy.clearSelection}
                          loadingLabel={copy.loading}
                          noResultsLabel={copy.noResults}
                          typeToSearchLabel={copy.typeToSearch}
                          moreResultsLabel={copy.moreResults}
                          required
                          ariaInvalid={Boolean(
                            issueFor(`lines[${index}].requestedText`) ??
                            issueFor(`lines[${index}].productId`),
                          )}
                          ariaDescribedBy={
                            (issueFor(`lines[${index}].requestedText`) ??
                            issueFor(`lines[${index}].productId`))
                              ? `${fieldDomId((issueFor(`lines[${index}].requestedText`) ?? issueFor(`lines[${index}].productId`))!.field)}-error`
                              : undefined
                          }
                          className="mt-1"
                        />
                      </label>
                      <label
                        htmlFor={fieldDomId(`lines[${index}].quantity`)}
                        className="text-xs font-medium text-text-2"
                      >
                        {copy.quantity}
                        <input
                          id={fieldDomId(`lines[${index}].quantity`)}
                          type="number"
                          min="0.0001"
                          step="any"
                          placeholder={requestQuantityCopy[locale].optional}
                          value={line.quantity}
                          onChange={(e) =>
                            updateLine(line.id, { quantity: e.target.value })
                          }
                          aria-invalid={Boolean(
                            issueFor(`lines[${index}].quantity`),
                          )}
                          aria-describedby={
                            issueFor(`lines[${index}].quantity`)
                              ? `${fieldDomId(`lines[${index}].quantity`)}-error`
                              : undefined
                          }
                          className="mt-1 h-10 w-full rounded-input border border-border-1 bg-surface px-3 text-sm text-text-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border"
                        />
                      </label>
                      <label
                        htmlFor={fieldDomId(`lines[${index}].uom`)}
                        className="text-xs font-medium text-text-2"
                      >
                        {copy.unit}
                        <select
                          id={fieldDomId(`lines[${index}].uom`)}
                          value={line.uom}
                          onChange={(e) =>
                            updateLine(line.id, { uom: e.target.value })
                          }
                          required
                          aria-invalid={Boolean(
                            issueFor(`lines[${index}].uom`),
                          )}
                          aria-describedby={
                            issueFor(`lines[${index}].uom`)
                              ? `${fieldDomId(`lines[${index}].uom`)}-error`
                              : undefined
                          }
                          className="mt-1 h-10 w-full rounded-input border border-border-1 bg-surface px-3 text-sm text-text-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border"
                        >
                          <option value="pcs">pcs</option>
                          <option value="set">set</option>
                          <option value="kg">kg</option>
                          <option value="m">m</option>
                          <option value="box">box</option>
                        </select>
                      </label>
                      <button
                        type="button"
                        disabled={draft.lines.length === 1}
                        onClick={() =>
                          setDraft((current) => ({
                            ...current,
                            lines: current.lines.filter(
                              (item) => item.id !== line.id,
                            ),
                          }))
                        }
                        className="self-end rounded-button px-3 py-2 text-xs text-tone-critical-fg hover:bg-tone-critical-bg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone-critical-bd disabled:opacity-30"
                      >
                        {copy.remove}
                      </button>
                    </fieldset>
                  ))}
                </section>

                <section className="grid gap-3 rounded-card border border-border-1 p-4 sm:grid-cols-2">
                  <div>
                    <label
                      htmlFor={fieldDomId("responsibleUserId")}
                      className="text-xs font-medium text-text-2"
                    >
                      {copy.owner}
                    </label>
                    <AutocompleteSelect
                      inputId={fieldDomId("responsibleUserId")}
                      options={users}
                      value={draft.responsibleUserId}
                      onChange={(value, label) =>
                        setDraft((current) => ({
                          ...current,
                          responsibleUserId: value,
                          responsibleUserName: label,
                          responsibleRoleCode: value
                            ? preferredRole(
                                users.find((user) => user.value === value)
                                  ?.roles ?? [],
                              )
                            : "",
                        }))
                      }
                      disabled={referenceLoading}
                      required
                      ariaInvalid={Boolean(issueFor("responsibleUserId"))}
                      ariaDescribedBy={
                        issueFor("responsibleUserId")
                          ? `${fieldDomId("responsibleUserId")}-error`
                          : undefined
                      }
                      placeholder={
                        referenceLoading ? copy.loadingUsers : copy.searchUsers
                      }
                      clearLabel={copy.clearSelection}
                      loadingLabel={copy.loading}
                      noResultsLabel={copy.noResults}
                      typeToSearchLabel={copy.typeToSearch}
                      moreResultsLabel={copy.moreResults}
                    />
                  </div>
                  <label
                    htmlFor={fieldDomId("responsibleRoleCode")}
                    className="text-xs font-medium text-text-2"
                  >
                    {copy.responsibleRole}
                    <select
                      id={fieldDomId("responsibleRoleCode")}
                      value={draft.responsibleRoleCode}
                      onChange={(e) =>
                        setDraft((current) => ({
                          ...current,
                          responsibleRoleCode: e.target.value,
                        }))
                      }
                      required
                      aria-invalid={Boolean(issueFor("responsibleRoleCode"))}
                      aria-describedby={
                        issueFor("responsibleRoleCode")
                          ? `${fieldDomId("responsibleRoleCode")}-error`
                          : undefined
                      }
                      className="mt-1 h-10 w-full rounded-input border border-border-1 bg-surface px-3 text-sm text-text-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border"
                    >
                      <option value="">{copy.selectRole}</option>
                      {responsibleRoleOptions.map((role) => (
                        <option key={role} value={role}>
                          {roleLabel(copy, role)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label
                    htmlFor={fieldDomId("nextAction")}
                    className="sm:col-span-2 text-xs font-medium text-text-2"
                  >
                    {copy.nextAction}
                    <input
                      id={fieldDomId("nextAction")}
                      value={draft.nextAction}
                      onChange={(e) =>
                        setDraft((current) => ({
                          ...current,
                          nextAction: e.target.value,
                        }))
                      }
                      required
                      aria-invalid={Boolean(issueFor("nextAction"))}
                      aria-describedby={
                        issueFor("nextAction")
                          ? `${fieldDomId("nextAction")}-error`
                          : undefined
                      }
                      className="mt-1 h-10 w-full rounded-input border border-border-1 bg-surface px-3 text-sm text-text-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border"
                    />
                  </label>
                  <label
                    htmlFor={fieldDomId("targetResponseAt")}
                    className="text-xs font-medium text-text-2"
                  >
                    {copy.dueDate}
                    <input
                      id={fieldDomId("targetResponseAt")}
                      type="date"
                      value={draft.targetResponseAt}
                      onChange={(e) =>
                        setDraft((current) => ({
                          ...current,
                          targetResponseAt: e.target.value,
                        }))
                      }
                      aria-invalid={Boolean(issueFor("targetResponseAt"))}
                      aria-describedby={
                        issueFor("targetResponseAt")
                          ? `${fieldDomId("targetResponseAt")}-error`
                          : undefined
                      }
                      className="mt-1 h-10 w-full rounded-input border border-border-1 bg-surface px-3 text-sm text-text-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border"
                    />
                  </label>
                  <label
                    htmlFor={fieldDomId("incotermCode")}
                    className="text-xs font-medium text-text-2"
                  >
                    {copy.incotermCode}
                    <select
                      id={fieldDomId("incotermCode")}
                      value={draft.incotermCode}
                      onChange={(event) =>
                        setDraft((current) => ({
                          ...current,
                          incotermCode: event.target.value,
                        }))
                      }
                      aria-invalid={Boolean(issueFor("incotermCode"))}
                      aria-describedby={
                        issueFor("incotermCode")
                          ? `${fieldDomId("incotermCode")}-error`
                          : undefined
                      }
                      className="mt-1 h-10 w-full rounded-input border border-border-1 bg-surface px-3 text-sm text-text-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border"
                    >
                      <option value="">{copy.incotermUnspecified}</option>
                      {INCOTERMS_2020_CODES.map((code) => (
                        <option key={code} value={code}>
                          {code}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label
                    htmlFor={fieldDomId("incotermPlace")}
                    className="text-xs font-medium text-text-2"
                  >
                    {copy.incotermPlace}
                    <input
                      id={fieldDomId("incotermPlace")}
                      value={draft.incotermPlace}
                      onChange={(event) =>
                        setDraft((current) => ({
                          ...current,
                          incotermPlace: event.target.value,
                        }))
                      }
                      maxLength={200}
                      aria-invalid={Boolean(issueFor("incotermPlace"))}
                      aria-describedby={
                        issueFor("incotermPlace")
                          ? `${fieldDomId("incotermPlace")}-error`
                          : undefined
                      }
                      className="mt-1 h-10 w-full rounded-input border border-border-1 bg-surface px-3 text-sm text-text-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border"
                    />
                  </label>
                  <label className="text-xs font-medium text-text-2">
                    {copy.waitingFor}
                    <select
                      value={draft.waitingPartyType}
                      onChange={(e) =>
                        setDraft((current) => ({
                          ...current,
                          waitingPartyType: e.target.value,
                        }))
                      }
                      className="mt-1 h-10 w-full rounded-input border border-border-1 bg-surface px-3 text-sm text-text-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border"
                    >
                      <option value="">{copy.notWaiting}</option>
                      <option value="customer">{copy.customer}</option>
                      <option value="supplier">{copy.supplier}</option>
                      <option value="internal">{copy.internal}</option>
                      <option value="system">{copy.system}</option>
                      <option value="other">{copy.other}</option>
                    </select>
                  </label>
                  <label
                    htmlFor={fieldDomId("waitingReason")}
                    className="sm:col-span-2 text-xs font-medium text-text-2"
                  >
                    {copy.waitingReason}
                    <input
                      id={fieldDomId("waitingReason")}
                      value={draft.waitingReason}
                      onChange={(e) =>
                        setDraft((current) => ({
                          ...current,
                          waitingReason: e.target.value,
                        }))
                      }
                      aria-invalid={Boolean(issueFor("waitingReason"))}
                      aria-describedby={
                        issueFor("waitingReason")
                          ? `${fieldDomId("waitingReason")}-error`
                          : undefined
                      }
                      className="mt-1 h-10 w-full rounded-input border border-border-1 bg-surface px-3 text-sm text-text-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border"
                    />
                  </label>
                  <label
                    htmlFor={fieldDomId("attachments")}
                    className="sm:col-span-2 text-xs font-medium text-text-2"
                  >
                    {copy.attachments}
                    <input
                      ref={fileInputRef}
                      id={fieldDomId("attachments")}
                      type="file"
                      multiple
                      accept="image/*,.pdf,.txt,.doc,.docx,.xls,.xlsx,.csv"
                      aria-invalid={Boolean(issueFor("attachments"))}
                      aria-describedby={`${idPrefix}-attachments-hint${issueFor("attachments") ? ` ${fieldDomId("attachments")}-error` : ""}`}
                      onChange={(e) => {
                        const next = Array.from(e.target.files ?? []);
                        setFiles(next);
                        setPendingAttachmentNames(
                          next.map((file) => file.name),
                        );
                      }}
                      className="mt-1 block w-full rounded-input border border-dashed border-border-2 bg-surface px-3 py-2 text-sm text-text-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border file:me-3 file:rounded-button file:border-0 file:bg-accent file:px-3 file:py-1.5 file:text-text-inverse"
                    />
                    <span
                      id={`${idPrefix}-attachments-hint`}
                      className="mt-1 block text-[11px] text-text-3"
                    >
                      {copy.attachmentsHint}
                    </span>
                    {pendingAttachmentNames.length > 0 && (
                      <span className="mt-1 block break-words text-[11px] text-text-3">
                        {copy.pending}: {pendingAttachmentNames.join(", ")}
                      </span>
                    )}
                  </label>
                </section>
              </div>

              <aside className="space-y-3">
                <div aria-live="polite" className="space-y-2">
                  {identityError && (
                    <AsyncError
                      message={identityError}
                      retryLabel={copy.retry}
                      onRetry={() => void loadIdentity()}
                    />
                  )}
                  {referenceError && (
                    <AsyncError
                      message={referenceError}
                      retryLabel={copy.retry}
                      onRetry={() => void loadReferences()}
                    />
                  )}
                  {contactsError && draft.requesterCompanyId && (
                    <AsyncError
                      message={contactsError}
                      retryLabel={copy.retry}
                      onRetry={() =>
                        void loadContacts(draft.requesterCompanyId)
                      }
                    />
                  )}
                  {previewError && (
                    <AsyncError
                      message={previewError}
                      retryLabel={copy.retry}
                      onRetry={() => void loadPreview()}
                    />
                  )}
                  {storageSaving && (
                    <p
                      role="status"
                      className="rounded-input border border-border-1 bg-surface-2 p-3 text-xs text-text-2"
                    >
                      {copy.savingDraft}
                    </p>
                  )}
                  {storageError && (
                    <AsyncError
                      message={storageError}
                      retryLabel={copy.retrySave}
                      onRetry={retryDraftSave}
                    />
                  )}
                </div>
                {shownIssues.length > 0 && (
                  <section
                    role="region"
                    aria-label={copy.clarificationRequired}
                    className="rounded-card border border-tone-attention-bd bg-tone-attention-bg p-4"
                  >
                    <h3 className="text-sm font-semibold text-tone-attention-fg">
                      {copy.clarificationRequired}
                    </h3>
                    <ul className="mt-2 list-disc space-y-1 ps-4 text-xs text-tone-attention-fg">
                      {shownIssues.map((issue, index) => (
                        <li
                          id={`${fieldDomId(issue.field)}-error`}
                          key={`${issue.field}-${index}`}
                        >
                          <button
                            type="button"
                            className="text-start underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone-attention-bd"
                            onClick={() =>
                              document
                                .getElementById(fieldDomId(issue.field))
                                ?.focus()
                            }
                          >
                            {issue.message}
                          </button>
                        </li>
                      ))}
                    </ul>
                  </section>
                )}
                <section className="rounded-card border border-border-1 bg-surface-2 p-4 text-xs text-text-2">
                  <h3 className="font-semibold text-text-1">
                    {copy.retrySafeTitle}
                  </h3>
                  <p className="mt-1 leading-5">{copy.retrySafeBody}</p>
                  {createdRfqId && (
                    <p className="mt-2 break-all font-mono text-[10px] text-tone-success-fg">
                      {copy.createdRetry(createdRfqId)}
                    </p>
                  )}
                </section>
                {error && (
                  <p
                    role="alert"
                    className="rounded-card border border-tone-critical-bd bg-tone-critical-bg p-3 text-xs text-tone-critical-fg"
                  >
                    {error}
                  </p>
                )}
              </aside>
            </div>

            <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-border-1 px-5 py-4">
              <button
                type="button"
                onClick={discard}
                disabled={submitting}
                className="rounded-button px-3 py-2 text-sm text-text-3 hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border disabled:opacity-45"
              >
                {copy.discard}
              </button>
              <button
                type="submit"
                disabled={
                  submitting ||
                  loading ||
                  contactsLoading ||
                  storageSaving ||
                  !draftReady ||
                  !draftPersistenceReady ||
                  Boolean(identityError)
                }
                className="rounded-button bg-accent px-5 py-2.5 text-sm font-semibold text-text-inverse hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border disabled:cursor-not-allowed disabled:opacity-45"
              >
                {submitting
                  ? copy.finishing
                  : mode === "phone"
                    ? copy.createControlled
                    : copy.confirmCreate}
              </button>
            </footer>
          </form>
        </div>
      )}
    </>
  );
}
