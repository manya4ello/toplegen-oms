import type { SupplierInquiryDeliveryContext } from "@/lib/domain";
import {
  buildDeliveryRequest,
  canSafelyRetryDelivery,
  defaultDeliveryDraft,
  deliveryDraftStorageKey,
  deliveryResolutionStorageKey,
  deliveryRetryDraft,
  deliveryStatusTone,
  isDeliveryDraftValid,
  parseStoredDeliveryDraft,
  parseStoredResolution,
  prepareDeliverySubmission,
  prepareResolutionSubmission,
  retryPreparationRequired,
  reconcileStoredDraft,
  requiresUnknownResolution,
  unknownResolutionReady,
} from "./supplier-inquiry-delivery-model";

const context: SupplierInquiryDeliveryContext = {
  inquiry: {
    id: "inquiry-1",
    inquiryNo: "INQ-001",
    status: "draft",
    deliveryState: "not_sent",
    supplierCompanyId: "supplier-1",
    supplierCompanyName: "Supplier One",
    sourceRfqId: "rfq-1",
    sourceRfqNo: "RFQ-001",
    deadlineAt: null,
    updatedAt: "2026-07-12T10:00:00.000Z",
    lines: [],
  },
  recipients: [
    {
      id: "recipient-secondary",
      sourceType: "contact",
      sourceId: "contact-2",
      email: "secondary@example.test",
      displayName: "Secondary",
      isRecommended: false,
    },
    {
      id: "recipient-primary",
      sourceType: "channel",
      sourceId: "channel-1",
      email: "primary@example.test",
      displayName: "Primary",
      isRecommended: true,
    },
  ],
  senderIdentities: [
    {
      id: "smtp:bad",
      kind: "smtp",
      fromEmail: "bad@example.test",
      displayName: null,
      ready: false,
      reason: "Connection unavailable",
    },
    {
      id: "smtp:ready",
      kind: "smtp",
      fromEmail: "buyer@example.test",
      displayName: "Buyer",
      ready: true,
      reason: null,
    },
  ],
  languages: ["en", "ru", "he"],
  defaultLanguage: "ru",
  preview: {
    language: "ru",
    templateVersion: "supplier-inquiry-v1",
    subject: "Запрос INQ-001",
    bodyText: "Просим предоставить предложение.",
    bodyHtml: "<p>Просим предоставить предложение.</p>",
  },
  deliveries: [],
  actions: { canSend: true, canResolveUnknown: false },
  blockers: [],
};

describe("supplier inquiry delivery model", () => {
  it("selects the recommended recipient and server language but leaves the sender empty", () => {
    expect(defaultDeliveryDraft(context)).toEqual({
      recipientCandidateId: "recipient-primary",
      senderIdentityId: "",
      language: "ru",
      note: "",
      retryOfDeliveryId: null,
      confirmDuplicateRisk: false,
    });
  });

  it("requires an explicit ready sender before the draft is valid", () => {
    const draft = defaultDeliveryDraft(context);

    expect(isDeliveryDraftValid(draft, context)).toBe(false);
    expect(
      isDeliveryDraftValid({ ...draft, senderIdentityId: "smtp:ready" }, context),
    ).toBe(true);
    expect(
      isDeliveryDraftValid({ ...draft, senderIdentityId: "smtp:bad" }, context),
    ).toBe(false);
  });

  it("isolates durable drafts by tenant, actor and inquiry", () => {
    expect(deliveryDraftStorageKey("tenant/a", "user/1", "inquiry/9")).toBe(
      "toplegen:supplier-inquiry-delivery:v1:tenant%2Fa:user%2F1:inquiry%2F9",
    );
    expect(
      deliveryResolutionStorageKey(
        "tenant/a",
        "user/1",
        "inquiry/9",
        "delivery/3",
      ),
    ).toBe(
      "toplegen:supplier-inquiry-delivery:v1:tenant%2Fa:user%2F1:inquiry%2F9:delivery%2F3:resolve",
    );
  });

  it("rejects malformed local-storage payloads without throwing", () => {
    expect(parseStoredDeliveryDraft("not-json")).toBeNull();
    expect(parseStoredDeliveryDraft(JSON.stringify({ version: 1 }))).toBeNull();
    expect(
      parseStoredDeliveryDraft(
        JSON.stringify({
          version: 1,
          savedAt: "now",
          draft: {
            recipientCandidateId: "r",
            senderIdentityId: "s",
            language: "de",
            note: "",
            retryOfDeliveryId: null,
            confirmDuplicateRisk: false,
          },
          submission: null,
        }),
      ),
    ).toBeNull();
    expect(parseStoredResolution("not-json")).toBeNull();
    expect(
      parseStoredResolution(
        JSON.stringify({
          version: 1,
          intent: "resolve",
          deliveryId: "delivery-1",
          payload: { decision: "maybe", evidenceNote: "Checked" },
          submission: { key: "key", payloadFingerprint: "hash" },
          savedAt: "now",
        }),
      ),
    ).toBeNull();
  });

  it("reconciles a stale recipient but clears a removed sender without replacement", () => {
    const stored = {
      version: 1 as const,
      savedAt: "2026-07-12T10:00:00Z",
      submission: null,
      draft: {
        ...defaultDeliveryDraft(context),
        recipientCandidateId: "removed",
        senderIdentityId: "removed",
        language: "he" as const,
      },
    };
    expect(reconcileStoredDraft(stored, context).draft).toMatchObject({
      recipientCandidateId: "recipient-primary",
      senderIdentityId: "",
      language: "he",
    });
  });

  it("keeps an explicitly selected ready sender and clears one that is revoked", () => {
    const selected = {
      version: 1 as const,
      savedAt: "2026-07-12T10:00:00Z",
      submission: null,
      draft: {
        ...defaultDeliveryDraft(context),
        senderIdentityId: "smtp:ready",
      },
    };

    expect(reconcileStoredDraft(selected, context).draft.senderIdentityId).toBe(
      "smtp:ready",
    );
    expect(
      reconcileStoredDraft(
        {
          ...selected,
          draft: { ...selected.draft, senderIdentityId: "smtp:bad" },
        },
        context,
      ).draft.senderIdentityId,
    ).toBe("");
  });

  it("reuses one key for a lost response and requires an explicit new revision after edits", () => {
    const payload = buildDeliveryRequest(
      defaultDeliveryDraft(context),
      context.inquiry.updatedAt,
    );
    const createKey = jest.fn().mockReturnValueOnce("key-1").mockReturnValueOnce("key-2");
    const first = prepareDeliverySubmission(null, payload, createKey);
    expect(first).toMatchObject({ ok: true, replay: false });
    if (!first.ok) throw new Error("expected submission");
    expect(prepareDeliverySubmission(first.submission, payload, createKey)).toEqual({
      ok: true,
      submission: first.submission,
      replay: true,
    });

    const changed = { ...payload, note: "A deliberate correction" };
    expect(
      prepareDeliverySubmission(first.submission, changed, createKey),
    ).toEqual({ ok: false, reason: "revision_required" });
    const revision = prepareDeliverySubmission(
      first.submission,
      changed,
      createKey,
      true,
    );
    expect(revision).toMatchObject({
      ok: true,
      replay: false,
      submission: { key: "key-2" },
    });
  });

  it("persists exact resolve replay and rotates only for changed or explicit new intent", () => {
    const createKey = jest
      .fn()
      .mockReturnValueOnce("resolve-1")
      .mockReturnValueOnce("resolve-2")
      .mockReturnValueOnce("resolve-3");
    const payload = {
      decision: "confirmed_not_delivered" as const,
      evidenceNote: "Checked SMTP sent folder",
    };
    const first = prepareResolutionSubmission(
      null,
      "delivery-1",
      payload,
      createKey,
    );
    expect(first).toMatchObject({
      replay: false,
      submission: { key: "resolve-1" },
    });
    expect(
      prepareResolutionSubmission(
        first.submission,
        "delivery-1",
        payload,
        createKey,
      ),
    ).toEqual({ submission: first.submission, replay: true });

    const changedEvidence = prepareResolutionSubmission(
      first.submission,
      "delivery-1",
      { ...payload, evidenceNote: "Checked provider logs" },
      createKey,
    );
    expect(changedEvidence.submission.key).toBe("resolve-2");
    expect(changedEvidence.replay).toBe(false);

    const explicitNewIntent = prepareResolutionSubmission(
      null,
      "delivery-1",
      payload,
      createKey,
    );
    expect(explicitNewIntent.submission.key).toBe("resolve-3");
    expect(createKey).toHaveBeenCalledTimes(3);
  });

  it("preserves retry lineage and distinguishes safe from duplicate-risk retries", () => {
    const base = defaultDeliveryDraft(context);
    const attempt = {
      id: "delivery-1",
      revision: 1,
      status: "failed_before_send" as const,
      provider: "smtp" as const,
      senderFromEmail: "buyer@example.test",
      recipientEmail: "supplier@example.test",
      subjectSnapshot: "Inquiry",
      providerMessageId: null,
      rfcMessageId: "<delivery-1@example.test>",
      failureCode: "SMTP_NOT_CONFIGURED",
      failureDetail: null,
      createdAt: "2026-07-12T10:00:00Z",
      updatedAt: "2026-07-12T10:00:00Z",
    };

    const safeRetry = deliveryRetryDraft(base, attempt);
    expect(
      buildDeliveryRequest(safeRetry, context.inquiry.updatedAt),
    ).toMatchObject({
      retryOfDeliveryId: "delivery-1",
      confirmDuplicateRisk: false,
    });

    const unknownRetry = deliveryRetryDraft(base, {
      ...attempt,
      status: "outcome_unknown",
    });
    expect(
      buildDeliveryRequest(unknownRetry, context.inquiry.updatedAt),
    ).toMatchObject({
      retryOfDeliveryId: "delivery-1",
      confirmDuplicateRisk: true,
    });

    const confirmedRetry = deliveryRetryDraft(base, {
      ...attempt,
      status: "confirmed_not_delivered",
    });
    expect(confirmedRetry.confirmDuplicateRisk).toBe(true);
  });

  it("blocks a clean retryable reload until the latest attempt is prepared", () => {
    const latest = {
      id: "delivery-latest",
      revision: 2,
      status: "failed_before_send" as const,
      provider: "smtp" as const,
      senderFromEmail: "buyer@example.test",
      recipientEmail: "supplier@example.test",
      subjectSnapshot: "Inquiry",
      providerMessageId: null,
      rfcMessageId: "<delivery-latest@example.test>",
      failureCode: "SMTP_NOT_CONFIGURED",
      failureDetail: null,
      createdAt: "2026-07-12T11:00:00Z",
      updatedAt: "2026-07-12T11:00:00Z",
    };
    const retryContext = {
      ...context,
      inquiry: {
        ...context.inquiry,
        deliveryState: "failed_before_send" as const,
      },
      deliveries: [latest],
    };
    const clean = defaultDeliveryDraft(retryContext);
    expect(retryPreparationRequired(clean, retryContext)).toBe(true);
    expect(
      retryPreparationRequired(
        deliveryRetryDraft(clean, latest),
        retryContext,
      ),
    ).toBe(false);
  });

  it("drops stale retry lineage when a newer attempt becomes authoritative", () => {
    const attempt = (id: string, revision: number) => ({
      id,
      revision,
      status: "failed_before_send" as const,
      provider: "smtp" as const,
      senderFromEmail: "buyer@example.test",
      recipientEmail: "supplier@example.test",
      subjectSnapshot: "Inquiry",
      providerMessageId: null,
      rfcMessageId: `<${id}@example.test>`,
      failureCode: "SMTP_REJECTED",
      failureDetail: null,
      createdAt: "2026-07-12T11:00:00Z",
      updatedAt: "2026-07-12T11:00:00Z",
    });
    const stale = {
      version: 1 as const,
      savedAt: "2026-07-12T11:01:00Z",
      submission: {
        key: "stale-send-key",
        payloadFingerprint: "stale-retry-payload",
      },
      draft: {
        ...defaultDeliveryDraft(context),
        retryOfDeliveryId: "delivery-old",
        confirmDuplicateRisk: true,
      },
    };
    const retryContext = {
      ...context,
      inquiry: {
        ...context.inquiry,
        deliveryState: "failed_before_send" as const,
      },
      deliveries: [attempt("delivery-old", 1), attempt("delivery-new", 2)],
    };
    const reconciled = reconcileStoredDraft(stale, retryContext);
    expect(reconciled.draft.retryOfDeliveryId).toBeNull();
    expect(reconciled.draft.confirmDuplicateRisk).toBe(false);
    expect(reconciled.submission).toBeNull();
    expect(retryPreparationRequired(reconciled.draft, retryContext)).toBe(true);
  });

  it("preserves a valid submission when authoritative reconciliation does not change retry lineage", () => {
    const submission = {
      key: "valid-send-key",
      payloadFingerprint: "valid-payload",
    };
    const stored = {
      version: 1 as const,
      savedAt: "2026-07-12T11:01:00Z",
      submission,
      draft: defaultDeliveryDraft(context),
    };

    expect(reconcileStoredDraft(stored, context)).toEqual({
      draft: stored.draft,
      submission,
    });
  });

  it("maps safe retry, unknown resolution and status tones without optimistic sent", () => {
    expect(canSafelyRetryDelivery("failed_before_send")).toBe(true);
    expect(canSafelyRetryDelivery("outcome_unknown")).toBe(false);
    expect(requiresUnknownResolution("outcome_unknown")).toBe(true);
    expect(deliveryStatusTone("sent")).toBe("success");
    expect(deliveryStatusTone("outcome_unknown")).toBe("warning");
    expect(deliveryStatusTone("sending")).toBe("info");
    expect(deliveryStatusTone("not_sent")).toBe("neutral");
    expect(unknownResolutionReady("confirmed_delivered", "Checked Sent", false)).toBe(true);
    expect(unknownResolutionReady("confirmed_not_delivered", "Checked logs", false)).toBe(false);
    expect(unknownResolutionReady("confirmed_not_delivered", "Checked logs", true)).toBe(true);
  });
});
