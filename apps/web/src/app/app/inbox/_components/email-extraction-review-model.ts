export type ReviewFacts = {
  sku: string | null;
  mpn: string | null;
  brand: string | null;
  description: string | null;
  quantity: string | null;
  unit: string | null;
  unitPrice: string | null;
  currencyCode: string | null;
};
export type ProductChoice =
  | { kind: "unresolved" }
  | { kind: "catalog"; productId: string; selection: "suggestion" | "manual" }
  | { kind: "proposal"; proposalId: string };
export type CounterpartyChoice =
  | { kind: "unresolved" }
  | {
      kind: "company";
      companyId: string;
      contactId: string | null;
      selection: "suggestion" | "manual";
    }
  | { kind: "proposal"; proposalId: string };
export type ProductProjection =
  | ProductChoice
  | { kind: "unavailable"; reason: string };
export type ItemState = {
  itemId: string;
  revision: number;
  disposition: "unreviewed" | "confirmed" | "corrected" | "rejected";
  facts: ReviewFacts;
  productChoice: ProductProjection & {
    product?: { id: string; defaultName: string; internalCode: string | null };
  };
  reason: string | null;
};
export type CounterpartyState =
  | {
      revision: number;
      choice: CounterpartyChoice & {
        company?: { id: string; displayName: string };
        contact?: { id: string; fullName: string } | null;
      };
      reason: string | null;
    }
  | { status: "withheld" };
export type ProposalPayload =
  | {
      kind: "product";
      value: Pick<
        ReviewFacts,
        "sku" | "mpn" | "brand" | "description" | "unit"
      > & { name: string };
    }
  | {
      kind: "company";
      value: {
        displayName: string;
        senderEmail: string | null;
        senderDomain: string | null;
      };
    };
export type ReviewProposal = {
  id: string;
  kind: "product" | "company";
  itemId: string | null;
  revision: number;
  status: "proposed" | "withdrawn";
  payload: ProposalPayload;
  reason?: string | null;
};
export type ReviewHistory = {
  revision: number;
  operationId: string;
  actorId: string | null;
  actorPrincipalType: string;
  createdAt: string;
  target: {
    kind: "item" | "counterparty" | "proposal";
    itemId?: string;
    proposalId?: string;
  };
  before: ItemState | CounterpartyState | ReviewProposal | { status: "absent" };
  after: ItemState | CounterpartyState | ReviewProposal;
  changedCategories: string[];
};
function isCompanyHistory(row: ReviewHistory): boolean {
  return (
    row.target.kind === "counterparty" ||
    ("payload" in row.before && row.before.payload.kind === "company") ||
    ("payload" in row.after && row.after.payload.kind === "company")
  );
}
export type OperationReceipt =
  | { operationId: string; status: "not_observed" }
  | {
      operationId: string;
      status: "committed";
      generation: number;
      historical: boolean;
      receipt: ReviewHistory | { status: "withheld" };
    };
export type OriginalItem = ReviewFacts & {
  id: string;
  ordinal: number;
  rawText: string;
  confidence: number;
  matchStatus: string;
  matchedProduct: { id: string; defaultName: string } | null;
  candidates: {
    id: string;
    defaultName: string;
    internalCode: string | null;
  }[];
  sourceEvidence: {
    sourceId: string;
    windowId: string;
    quote: string;
    segments: {
      page?: number;
      sheet?: string;
      row?: number;
      cell?: string;
      kind: string;
    }[];
  } | null;
  matching?: { outcome: string; coverage?: string } | null;
};
export type ReviewQuality = {
  generation: number;
  extracted: number;
  unreviewed: number;
  confirmed: number;
  corrected: number;
  rejected: number;
  reviewed: number;
  accepted: number;
  factFieldCorrections: number;
  productOverrides: number;
  catalogResolutions: number;
  productProposals: number;
  coverage: number | null;
  unchangedConfirmationRate: number | null;
  correctionRate: number | null;
  rejectionRate: number | null;
  acceptedMentionRate: number | null;
  evidence: "saved_generation_decisions" | "legacy_unknown";
  counterpartyInterventions?: number;
};
export type ReviewGeneration = {
  generation: number;
  revision: number;
  completedAt: string | null;
  sourceSchemaVersion: number | null;
  historical: boolean;
};
type ReviewPage = {
  schemaVersion: 1;
  status: "saved" | "legacy" | "unavailable";
  currentGeneration: number;
  eligibility: {
    canReview: boolean;
    reason: string | null;
    sourceFresh?: boolean;
    provenance?: string;
  };
  generations: ReviewGeneration[];
  nextGenerationCursor: number | null;
  operation: OperationReceipt | null;
};
export type ReviewResponse = ReviewPage & Partial<ReviewDocument>;
export type ReviewDocument = {
  reviewId: string | null;
  jobId: string;
  generation: number;
  revision: number;
  sourceHash: string;
  originalSourceHash: string;
  originalSnapshotHash?: string | null;
  counterpartyRevision?: number;
  sourceSchemaVersion: number | null;
  historical: boolean;
  original: {
    completedAt: string | null;
    promptVersion: string | null;
    provider: { code: string | null; model: string | null } | null;
    inputCharCount: number;
    inputTruncated: boolean;
    items: OriginalItem[];
    sourceCoverage: {
      status: string;
      sources: {
        sourceId: string;
        fileName?: string;
        basis?: string;
        outcome: string;
      }[];
    };
    matching: {
      policy: { revision: number; policyHash: string } | null;
      staleness: { status: string; reasons: string[] };
      sender: {
        status: string;
        reason: string | null;
        method?: string | null;
        candidates?: {
          companyId: string;
          companyDisplayName: string;
          contactId: string | null;
          contactName: string | null;
        }[];
      };
    };
  };
  state: { items: ItemState[]; counterparty: CounterpartyState };
  proposals: ReviewProposal[];
  history: ReviewHistory[];
  nextHistoryCursor: number | null;
  quality: ReviewQuality;
};
export function hasReview(
  data: ReviewResponse | null,
): data is ReviewResponse & ReviewDocument {
  return !!data?.state && !!data.original && data.generation !== undefined;
}
export type ReviewDraft =
  | {
      kind: "item";
      itemId: string;
      action: "accept" | "reject" | "reopen";
      facts: ReviewFacts;
      productChoice: ProductChoice;
      reason: string;
    }
  | { kind: "counterparty"; choice: CounterpartyChoice; reason: string }
  | {
      kind: "proposal";
      action: "create" | "edit" | "withdraw";
      itemId: string | null;
      proposalId?: string;
      payload: ProposalPayload;
      reason: string;
    };
export function isCompanyDraft(draft: ReviewDraft | null): boolean {
  return (
    draft?.kind === "counterparty" ||
    (draft?.kind === "proposal" && draft.payload.kind === "company")
  );
}
type BaseCommand = {
  operationId: string;
  expectedGeneration: number;
  expectedSourceHash: string;
  expectedRevision: number;
};
export type ReviewCommand = BaseCommand &
  (
    | {
        command: "item";
        itemId: string;
        expectedItemRevision: number;
        action: "accept";
        facts: ReviewFacts;
        productChoice: ProductChoice;
        reason?: string;
      }
    | {
        command: "item";
        itemId: string;
        expectedItemRevision: number;
        action: "reject" | "reopen";
        reason: string;
      }
    | {
        command: "counterparty";
        expectedCounterpartyRevision: number;
        expectedSenderHash: string;
        choice: CounterpartyChoice;
        reason?: string;
      }
    | {
        command: "proposal";
        action: "create";
        itemId: string | null;
        expectedTargetRevision: number;
        expectedSenderHash?: string;
        payload: ProposalPayload;
        reason?: string;
      }
    | {
        command: "proposal";
        action: "edit";
        proposalId: string;
        expectedProposalRevision: number;
        expectedTargetRevision: number;
        expectedSenderHash?: string;
        payload: ProposalPayload;
        reason?: string;
      }
    | {
        command: "proposal";
        action: "withdraw";
        proposalId: string;
        expectedProposalRevision: number;
        expectedTargetRevision: number;
        expectedSenderHash?: string;
        reason: string;
      }
  );
export const factLimits: Record<keyof ReviewFacts, number> = {
  sku: 160,
  mpn: 160,
  brand: 160,
  description: 1000,
  quantity: 19,
  unit: 40,
  unitPrice: 19,
  currencyCode: 3,
};
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export function validDecimal(value: string | null, scale: number): boolean {
  return (
    value === null ||
    new RegExp(`^(?:0|[1-9]\\d{0,${17 - scale}})(?:\\.\\d{1,${scale}})?$`).test(
      value,
    )
  );
}
export function validateDraft(
  draft: ReviewDraft,
  data: ReviewResponse & ReviewDocument,
): boolean {
  if (draft.reason.length > 1000) return false;
  const reason = !!draft.reason.trim();
  if (draft.kind === "item") {
    const original = data.original.items.find((i) => i.id === draft.itemId);
    if (!original) return false;
    if (draft.action !== "accept") return reason;
    const choice = draft.productChoice;
    if (
      (choice.kind === "catalog" && !uuid.test(choice.productId)) ||
      (choice.kind === "proposal" && !uuid.test(choice.proposalId))
    )
      return false;
    if (
      original.matchStatus === "matched" &&
      original.matchedProduct &&
      (choice.kind !== "catalog" ||
        choice.productId !== original.matchedProduct.id) &&
      !reason
    )
      return false;
    return (
      Object.entries(draft.facts).every(
        ([key, value]) =>
          value === null ||
          value.length <= factLimits[key as keyof ReviewFacts],
      ) &&
      validDecimal(draft.facts.quantity, 4) &&
      validDecimal(draft.facts.unitPrice, 6) &&
      (draft.facts.currencyCode === null ||
        /^[A-Z]{3}$/.test(draft.facts.currencyCode))
    );
  }
  const sender = data.original.matching.sender;
  const uniqueSender =
    sender.status === "matched" && sender.candidates?.length === 1
      ? sender.candidates[0]
      : undefined;
  if (draft.kind === "counterparty") {
    if (
      uniqueSender &&
      (draft.choice.kind !== "company" ||
        draft.choice.companyId !== uniqueSender.companyId ||
        draft.choice.contactId !== uniqueSender.contactId) &&
      !reason
    )
      return false;
    return (
      draft.choice.kind === "unresolved" ||
      (draft.choice.kind === "proposal"
        ? uuid.test(draft.choice.proposalId)
        : uuid.test(draft.choice.companyId) &&
          (draft.choice.contactId === null ||
            uuid.test(draft.choice.contactId)))
    );
  }
  if (draft.action === "create" && !reason) {
    if (draft.payload.kind === "company" && uniqueSender) return false;
    const original = data.original.items.find(
      (item) => item.id === draft.itemId,
    );
    if (
      draft.payload.kind === "product" &&
      original?.matchStatus === "matched" &&
      original.matchedProduct
    )
      return false;
  }
  if (draft.action === "withdraw") return reason && !!draft.proposalId;
  const payload = draft.payload;
  const name =
    payload.kind === "product" ? payload.value.name : payload.value.displayName;
  if (!name.trim() || name.trim().length > 500) return false;
  if (payload.kind === "product")
    return Object.entries(payload.value).every(
      ([k, v]) =>
        k === "name" ||
        v === null ||
        v.length <= factLimits[k as keyof ReviewFacts],
    );
  return (
    (payload.value.senderEmail === null ||
      (payload.value.senderEmail.length <= 254 &&
        /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(payload.value.senderEmail))) &&
    (payload.value.senderDomain === null ||
      payload.value.senderDomain.length <= 253)
  );
}
export function makeReviewCommand(
  data: ReviewResponse & ReviewDocument,
  draft: ReviewDraft,
  operationId: string,
  senderHash?: string,
): ReviewCommand {
  if (!validateDraft(draft, data)) throw new Error("invalid");
  const base = {
    operationId,
    expectedGeneration: data.generation,
    expectedSourceHash: data.sourceHash,
    expectedRevision: data.revision,
  };
  const reason = draft.reason.trim() ? { reason: draft.reason.trim() } : {};
  if (draft.kind === "item") {
    const item = data.state.items.find((i) => i.itemId === draft.itemId);
    if (!item) throw new Error("invalid");
    const target = {
      ...base,
      command: "item" as const,
      itemId: item.itemId,
      expectedItemRevision: item.revision,
    };
    return draft.action === "accept"
      ? {
          ...target,
          action: "accept",
          facts: { ...draft.facts },
          productChoice:
            draft.productChoice.kind === "catalog"
              ? {
                  kind: "catalog",
                  productId: draft.productChoice.productId,
                  selection: draft.productChoice.selection,
                }
              : draft.productChoice.kind === "proposal"
                ? {
                    kind: "proposal",
                    proposalId: draft.productChoice.proposalId,
                  }
                : { kind: "unresolved" },
          ...reason,
        }
      : { ...target, action: draft.action, reason: draft.reason.trim() };
  }
  const counterparty = data.state.counterparty;
  if (draft.kind === "counterparty") {
    if ("status" in counterparty || !senderHash) throw new Error("invalid");
    return {
      ...base,
      command: "counterparty",
      expectedCounterpartyRevision: counterparty.revision,
      expectedSenderHash: senderHash,
      choice:
        draft.choice.kind === "company"
          ? {
              kind: "company",
              companyId: draft.choice.companyId,
              contactId: draft.choice.contactId,
              selection: draft.choice.selection,
            }
          : draft.choice.kind === "proposal"
            ? { kind: "proposal", proposalId: draft.choice.proposalId }
            : { kind: "unresolved" },
      ...reason,
    };
  }
  const proposal = data.proposals.find((p) => p.id === draft.proposalId);
  const target =
    draft.itemId === null
      ? "status" in counterparty
        ? undefined
        : counterparty
      : data.state.items.find((i) => i.itemId === draft.itemId);
  if (!target || (draft.payload.kind === "company" && !senderHash))
    throw new Error("invalid");
  const common = {
    ...base,
    command: "proposal" as const,
    expectedTargetRevision: target.revision,
    ...(draft.payload.kind === "company"
      ? { expectedSenderHash: senderHash }
      : {}),
    ...reason,
  };
  if (draft.action === "create")
    return {
      ...common,
      action: "create",
      itemId: draft.itemId,
      payload: structuredClone(draft.payload),
    };
  if (!proposal) throw new Error("invalid");
  const existing = {
    ...common,
    proposalId: proposal.id,
    expectedProposalRevision: proposal.revision,
  };
  return draft.action === "withdraw"
    ? { ...existing, action: "withdraw", reason: draft.reason.trim() }
    : { ...existing, action: "edit", payload: structuredClone(draft.payload) };
}
export async function hashSender(
  sender: string | null | undefined,
): Promise<string> {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(sender ?? ""),
  );
  return Array.from(new Uint8Array(bytes), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}
export function mergeHistory(
  existing: ReviewHistory[],
  page: ReviewHistory[],
): ReviewHistory[] {
  return [
    ...new Map(
      [...existing, ...page].map((row) => [row.revision, row]),
    ).values(),
  ].sort((a, b) => b.revision - a.revision);
}
export function mergeGenerations(
  existing: ReviewGeneration[],
  page: ReviewGeneration[],
): ReviewGeneration[] {
  return [
    ...new Map(
      [...existing, ...page].map((row) => [row.generation, row]),
    ).values(),
  ].sort((a, b) => b.generation - a.generation);
}
export type ReviewSessionState = {
  data: ReviewResponse | null;
  draft: ReviewDraft | null;
  busy: boolean;
  error: "load" | "save" | "invalid" | null;
  conflict: "revision" | "source" | null;
  pending: { command: ReviewCommand; payload: string } | null;
  recovery: OperationReceipt | null;
  saved: boolean;
};
/** Owns the real read/write boundary; every write is an explicit operator event. */
export class ReviewSession {
  state: ReviewSessionState = {
    data: null,
    draft: null,
    busy: false,
    error: null,
    conflict: null,
    pending: null,
    recovery: null,
    saved: false,
  };
  private sequence = 0;
  private active = true;
  private companyPermission = true;
  private draftSource: { generation: number; sourceHash: string } | null = null;
  constructor(
    readonly endpoint: string,
    private changed: (state: ReviewSessionState) => void,
    private fetcher: typeof fetch = (...args) => fetch(...args),
    private operationId = () => crypto.randomUUID(),
  ) {}
  private update(value: Partial<ReviewSessionState>) {
    this.state = { ...this.state, ...value };
    if (
      isCompanyDraft(this.state.draft) &&
      (!this.companyPermission ||
        (hasReview(this.state.data) &&
          "status" in this.state.data.state.counterparty))
    )
      this.state = { ...this.state, draft: null, conflict: null };
    if (!this.state.draft) this.draftSource = null;
    this.changed(this.state);
  }
  setCompanyPermission(allowed: boolean) {
    if (this.companyPermission === allowed) return;
    this.companyPermission = allowed;
    this.update({});
  }
  private companyAllowed() {
    return (
      this.companyPermission &&
      hasReview(this.state.data) &&
      !("status" in this.state.data.state.counterparty)
    );
  }
  suspend() {
    this.active = false;
    this.sequence++;
    this.update({ busy: false });
  }
  activate() {
    this.active = true;
    return this.load();
  }
  edit(draft: ReviewDraft | null) {
    if (
      !this.state.busy &&
      !this.state.pending &&
      (!this.state.conflict || draft === null)
    ) {
      if (draft && !this.draftSource && hasReview(this.state.data))
        this.draftSource = {
          generation: this.state.data.generation,
          sourceHash: this.state.data.sourceHash,
        };
      this.update({ draft, conflict: null, error: null, saved: false });
    }
  }
  private async read(query: Record<string, number | string> = {}) {
    const params = new URLSearchParams(
      Object.entries(query).map(([k, v]) => [k, String(v)]),
    );
    const r = await this.fetcher(
      `${this.endpoint}${params.size ? `?${params}` : ""}`,
      { credentials: "include", cache: "no-store", method: "GET" },
    );
    if (!r.ok) throw new Error("load");
    return (await r.json()) as ReviewResponse;
  }
  private async revalidateHistory(
    previous: ReviewDocument,
    next: ReviewResponse & ReviewDocument,
    beforeRevision: number | undefined,
    seq: number,
    operationId?: string,
  ) {
    const products = previous.history.filter((row) => !isCompanyHistory(row));
    const remaining = new Set(
      previous.history.filter(isCompanyHistory).map((row) => row.revision),
    );
    const verified: ReviewHistory[] = [];
    let projection: ReviewResponse = next;
    // Pagination and operation receipts vary independently of the current
    // document. Every other server-projected field must describe one view.
    const currentView = (page: ReviewResponse) =>
      JSON.stringify({
        ...page,
        history: undefined,
        nextHistoryCursor: undefined,
        generations: undefined,
        nextGenerationCursor: undefined,
        operation: undefined,
      });
    const initialView = currentView(next);
    const result = (
      rows: ReviewHistory[],
      failed: boolean,
      changed = false,
    ) => ({
      rows,
      failed,
      projection,
      changed,
    });
    const consume = (page: ReviewDocument, upper: number) => {
      // The server cursor bounds raw revisions, including withheld rows.
      const lower = page.nextHistoryCursor ?? 0;
      for (const revision of remaining) {
        if (revision >= upper || revision < lower) continue;
        remaining.delete(revision);
        const projected = page.history.find((row) => row.revision === revision);
        if (projected) verified.push(projected);
      }
    };
    consume(next, beforeRevision ?? Infinity);
    while (remaining.size && this.companyPermission) {
      if (seq !== this.sequence || !this.active) return result(products, false);
      const highest = Math.max(...remaining);
      const upper = highest < 2147483646 ? highest + 1 : undefined;
      let page: ReviewResponse;
      try {
        page = await this.read({
          generation: next.generation,
          ...(upper !== undefined ? { beforeRevision: upper } : {}),
          limit: 100,
          ...(operationId ? { operationId } : {}),
        });
      } catch {
        return result(products, true);
      }
      if (seq !== this.sequence || !this.active) return result(products, false);
      projection = page;
      if (!hasReview(page) || currentView(page) !== initialView)
        // The later response governs current data and access. Earlier CRM
        // pages cannot be composed with it until an explicit coherent reload.
        return result(
          hasReview(page) ? mergeHistory(products, page.history) : [],
          true,
          true,
        );
      const count = remaining.size;
      consume(page, upper ?? Infinity);
      if (remaining.size === count) return result(products, true);
    }
    return result(
      mergeHistory(products, this.companyPermission ? verified : []),
      false,
    );
  }
  async load(
    query: {
      generation?: number;
      beforeRevision?: number;
      beforeGeneration?: number;
    } = {},
  ) {
    if (this.state.busy || !this.active) return;
    const seq = ++this.sequence;
    this.update({ busy: true, error: null });
    const pending = this.state.pending;
    try {
      let next = await this.read({
        ...query,
        ...(pending ? { operationId: pending.command.operationId } : {}),
      });
      if (seq !== this.sequence || !this.active) return;
      const previous = this.state.data;
      let retainedHistory: ReviewHistory[] = [];
      let historyReadFailed = false;
      if (
        (query.beforeRevision !== undefined ||
          query.beforeGeneration !== undefined) &&
        hasReview(next) &&
        hasReview(previous) &&
        next.generation === previous.generation &&
        next.sourceHash === previous.sourceHash
      ) {
        const reconciled = await this.revalidateHistory(
          previous,
          next,
          query.beforeRevision,
          seq,
          pending?.command.operationId,
        );
        if (seq !== this.sequence || !this.active) return;
        retainedHistory = reconciled.rows;
        historyReadFailed = reconciled.failed;
        const latest = reconciled.projection;
        if (
          hasReview(latest) &&
          latest.generation === next.generation &&
          latest.sourceHash === next.sourceHash
        )
          next = {
            ...latest,
            history: reconciled.changed
              ? mergeHistory(
                  next.history.filter((row) => !isCompanyHistory(row)),
                  latest.history,
                )
              : next.history,
            nextHistoryCursor: next.nextHistoryCursor,
            generations: next.generations,
            nextGenerationCursor: next.nextGenerationCursor,
          };
        else next = latest;
      }
      if (
        query.beforeRevision !== undefined &&
        hasReview(next) &&
        hasReview(previous) &&
        next.generation === previous.generation &&
        next.sourceHash === previous.sourceHash
      ) {
        next.history = mergeHistory(retainedHistory, next.history);
      }
      if (query.beforeGeneration !== undefined && previous)
        next.generations = mergeGenerations(
          previous.generations,
          next.generations,
        );
      if (
        hasReview(next) &&
        hasReview(previous) &&
        next.generation === previous.generation &&
        next.sourceHash === previous.sourceHash
      ) {
        if (query.beforeGeneration !== undefined) {
          next.history = retainedHistory;
          next.nextHistoryCursor = previous.nextHistoryCursor;
        }
        if (query.beforeRevision !== undefined) {
          next.generations = previous.generations;
          next.nextGenerationCursor = previous.nextGenerationCursor;
        }
      }
      const sourceChanged =
        this.state.draft &&
        (this.state.conflict === "source" ||
          !this.draftSource ||
          !hasReview(next) ||
          next.generation !== this.draftSource.generation ||
          next.currentGeneration !== this.draftSource.generation ||
          next.historical ||
          next.sourceHash !== this.draftSource.sourceHash ||
          !next.eligibility.sourceFresh);
      const revisionChanged =
        this.state.draft &&
        hasReview(previous) &&
        hasReview(next) &&
        next.generation === previous.generation &&
        next.revision !== previous.revision;
      this.update({
        data: next,
        ...(historyReadFailed ? { error: "load" as const } : {}),
        ...(sourceChanged
          ? { conflict: "source" as const }
          : revisionChanged
            ? { conflict: "revision" as const }
            : {}),
        ...(pending
          ? {
              recovery: next.operation,
              ...(next.operation?.status === "committed"
                ? { pending: null, draft: null, conflict: null, saved: true }
                : {}),
            }
          : {}),
      });
    } catch {
      if (seq === this.sequence && this.active) this.update({ error: "load" });
    } finally {
      if (seq === this.sequence && this.active) this.update({ busy: false });
    }
  }
  async save(senderHash?: string, reapply = false) {
    const { data, draft, conflict, pending, busy } = this.state;
    if (
      busy ||
      pending ||
      !this.active ||
      !hasReview(data) ||
      !draft ||
      (isCompanyDraft(draft) && !this.companyAllowed()) ||
      !data.eligibility.canReview ||
      data.historical ||
      data.generation !== data.currentGeneration ||
      (conflict &&
        (this.state.error === "load" || !(reapply && conflict === "revision")))
    )
      return;
    if (
      !this.draftSource ||
      data.generation !== this.draftSource.generation ||
      data.sourceHash !== this.draftSource.sourceHash ||
      !data.eligibility.sourceFresh
    ) {
      this.update({ conflict: "source" });
      return;
    }
    let command: ReviewCommand;
    try {
      command = makeReviewCommand(data, draft, this.operationId(), senderHash);
    } catch {
      this.update({ error: "invalid" });
      return;
    }
    await this.send({ command, payload: JSON.stringify(command) });
  }
  async retryExact() {
    if (
      !this.state.busy &&
      this.state.pending &&
      this.state.recovery?.status === "not_observed" &&
      (!("expectedSenderHash" in this.state.pending.command) ||
        this.companyAllowed()) &&
      this.active
    )
      await this.send(this.state.pending);
  }
  private async send(operation: { command: ReviewCommand; payload: string }) {
    const seq = ++this.sequence;
    this.update({
      busy: true,
      error: null,
      saved: false,
      pending: operation,
      recovery: null,
    });
    try {
      const r = await this.fetcher(this.endpoint, {
        method: "POST",
        credentials: "include",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: operation.payload,
      });
      if (seq !== this.sequence || !this.active) return;
      if (r.status === 409) {
        const body = (await r.json().catch(() => null)) as {
          code?: string;
        } | null;
        if (seq !== this.sequence || !this.active) return;
        if (
          body?.code !== "EMAIL_REVIEW_REVISION_CHANGED" &&
          body?.code !== "EMAIL_REVIEW_SOURCE_CHANGED"
        ) {
          this.update({
            error:
              body?.code === "EMAIL_REVIEW_REASON_REQUIRED"
                ? "invalid"
                : "save",
            pending: null,
          });
          return;
        }
        const conflict =
          body?.code === "EMAIL_REVIEW_REVISION_CHANGED" &&
          this.state.conflict !== "source"
            ? "revision"
            : "source";
        this.update({ conflict, pending: null, recovery: null });
        try {
          const next = await this.read();
          if (seq === this.sequence && this.active)
            this.update({
              data: next,
              ...(hasReview(next) &&
              next.generation === operation.command.expectedGeneration &&
              next.sourceHash === operation.command.expectedSourceHash &&
              next.eligibility.sourceFresh
                ? {}
                : { conflict: "source" as const }),
            });
        } catch {
          if (seq === this.sequence && this.active)
            this.update({ error: "load" });
        }
        return;
      }
      if (r.status >= 400 && r.status < 500) {
        this.update({ error: "save", pending: null });
        return;
      }
      if (!r.ok) throw new Error("unknown");
      const next = (await r.json()) as ReviewResponse;
      if (seq === this.sequence && this.active)
        this.update({
          data: next,
          draft: null,
          pending: null,
          recovery: next.operation,
          conflict: null,
          saved: true,
        });
    } catch {
      if (seq !== this.sequence || !this.active) return;
      this.update({ pending: operation, recovery: null });
      try {
        const next = await this.read({
          operationId: operation.command.operationId,
        });
        if (seq === this.sequence && this.active)
          this.update({
            data: next,
            recovery: next.operation,
            ...(next.operation?.status === "committed"
              ? { pending: null, draft: null, conflict: null, saved: true }
              : {}),
          });
      } catch {
        if (seq === this.sequence && this.active)
          this.update({ error: "load" });
      }
    } finally {
      if (seq === this.sequence && this.active) this.update({ busy: false });
    }
  }
}
