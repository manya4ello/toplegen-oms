import {
  defaultManualResponseDraft,
  manualResponseStorageKey,
  parseStoredManualResponseDraft,
  prepareManualResponseSubmission,
  validateManualResponseDraft,
} from "./manual-supplier-response-model";

const inquiry = {
  id: "11111111-1111-4111-8111-111111111111",
  inquiryNo: "INQ-42",
  supplierCompanyName: "Supplier",
  lines: [
    {
      id: "22222222-2222-4222-8222-222222222222",
      lineNo: 1,
      requestedText: "Drill 10 mm",
      quantity: 10,
      uom: "pcs",
      requestedDueDate: null,
      supplierProductCode: "SUP-10",
    },
  ],
};

describe("manual supplier response model", () => {
  it("starts with full inquiry-line coverage and keeps operation identity stable", () => {
    const draft = defaultManualResponseDraft(
      inquiry,
      "2026-07-12T10:00:00.000Z",
    );

    expect(draft.lines).toEqual([
      expect.objectContaining({
        inquiryLineId: inquiry.lines[0]!.id,
        disposition: "unresolved",
        description: inquiry.lines[0]!.requestedText,
        quotedQty: "10",
        uom: "pcs",
      }),
    ]);
    const payload = {
      ...draft,
      sourceChannel: "phone" as const,
      senderSnapshot: "Supplier sales desk",
      attestationNote: "Recorded during the supplier call.",
      responseText: "USD 12, seven days.",
    };
    const first = prepareManualResponseSubmission(null, payload, () => "key-1");
    const replay = prepareManualResponseSubmission(first, payload, () => "key-2");
    expect(replay).toEqual(first);
    expect(manualResponseStorageKey("tenant", "user", inquiry.id)).toContain(
      "tenant:user",
    );
  });

  it("requires attestation, source, and reviewable commercial values", () => {
    const draft = defaultManualResponseDraft(
      inquiry,
      "2026-07-12T10:00:00.000Z",
    );
    expect(validateManualResponseDraft(draft, inquiry)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "SENDER_REQUIRED" }),
        expect.objectContaining({ code: "ATTESTATION_REQUIRED" }),
        expect.objectContaining({ code: "RESPONSE_TEXT_REQUIRED" }),
        expect.objectContaining({ code: "UNRESOLVED" }),
      ]),
    );
  });

  it("restores capture, correction and review identities after a lost response", () => {
    const draft = defaultManualResponseDraft(
      inquiry,
      "2026-07-12T10:00:00.000Z",
    );
    const latestRevision = {
      id: "revision-2",
      responseId: "response-1",
      version: 2,
      kind: "manual_correction",
      status: "draft",
      lines: [],
    };
    const stored = parseStoredManualResponseDraft(
      JSON.stringify({
        version: 1,
        draft,
        submission: { fingerprint: "capture-fingerprint", key: "capture-key" },
        editSubmission: { fingerprint: "edit-fingerprint", key: "edit-key" },
        reviewSubmission: {
          fingerprint: "review-fingerprint",
          key: "review-key",
        },
        capture: {
          responseId: "response-1",
          inquiryId: inquiry.id,
          sourceChannel: "phone",
          sourceOccurredAt: "2026-07-12T10:00:00.000Z",
          evidenceManifestHash: "manifest",
          taskId: "task-1",
          revision: { ...latestRevision, id: "revision-1", version: 1 },
          reviewed: null,
          replayed: false,
        },
        latestRevision,
        pendingCorrection: {
          expectedVersion: 2,
          supplierReference: "SUP-LOST-RESPONSE",
          currencyCode: "USD",
          validUntil: null,
          leadTimeDays: 7,
          paymentTerms: null,
          incoterm: null,
          notes: null,
          lines: [],
        },
        savedAt: "2026-07-12T10:01:00.000Z",
      }),
    );

    expect(stored).toEqual(
      expect.objectContaining({
        submission: expect.objectContaining({ key: "capture-key" }),
        editSubmission: expect.objectContaining({ key: "edit-key" }),
        reviewSubmission: expect.objectContaining({ key: "review-key" }),
        capture: expect.objectContaining({ responseId: "response-1" }),
        latestRevision: expect.objectContaining({ id: "revision-2", version: 2 }),
        pendingCorrection: expect.objectContaining({
          expectedVersion: 2,
          supplierReference: "SUP-LOST-RESPONSE",
        }),
      }),
    );
    expect(
      parseStoredManualResponseDraft(
        JSON.stringify({
          version: 1,
          draft,
          submission: null,
          savedAt: "2026-07-12T10:01:00.000Z",
        }),
      ),
    ).toMatchObject({
      editSubmission: null,
      reviewSubmission: null,
      capture: null,
      latestRevision: null,
      pendingCorrection: null,
    });
  });

  it("restores a reviewed offer after capture replay on another device", () => {
    const draft = defaultManualResponseDraft(
      inquiry,
      "2026-07-12T10:00:00.000Z",
    );
    const reviewedRevision = {
      id: "revision-reviewed",
      responseId: "response-reviewed",
      version: 2,
      kind: "manual_correction",
      status: "reviewed",
      lines: [],
    };
    const stored = parseStoredManualResponseDraft(
      JSON.stringify({
        version: 1,
        draft,
        submission: null,
        capture: {
          responseId: "response-reviewed",
          inquiryId: inquiry.id,
          sourceChannel: "whatsapp",
          sourceOccurredAt: "2026-07-12T10:00:00.000Z",
          evidenceManifestHash: "manifest-reviewed",
          taskId: "task-reviewed",
          revision: reviewedRevision,
          reviewed: {
            revision: reviewedRevision,
            offer: {
              id: "offer-reviewed",
              offerNo: "OFF-REVIEWED",
              status: "reviewed",
              inquiryId: inquiry.id,
              demandGroupId: "group-reviewed",
            },
          },
          replayed: true,
        },
        latestRevision: reviewedRevision,
        savedAt: "2026-07-12T10:01:00.000Z",
      }),
    );

    expect(stored?.capture?.reviewed).toEqual(
      expect.objectContaining({
        offer: expect.objectContaining({ id: "offer-reviewed" }),
      }),
    );
    expect(stored?.latestRevision).toEqual(
      expect.objectContaining({ status: "reviewed" }),
    );
  });
});
