import {
  RFQ_DRAFT_TTL_MS,
  RFQ_INTAKE_COPY,
  draftPersistenceMarker,
  isDraftPersistenceReady,
  localizeIntakeIssue,
  ownedDraftEnvelope,
  readOwnedDraft,
  readOwnedDraftFromStorage,
  rfqAttachmentUploadFailure,
  rfqDraftStorageKey,
  roleLabel,
} from "./rfq-intake-ui";

describe("RFQ intake UI contract", () => {
  const owner = { tenantId: "tenant-a", userId: "user-a" };

  it("scopes draft keys by tenant, user, mode and source", () => {
    expect(rfqDraftStorageKey(owner, "phone", "new")).not.toBe(
      rfqDraftStorageKey(
        { tenantId: "tenant-a", userId: "user-b" },
        "phone",
        "new",
      ),
    );
    expect(rfqDraftStorageKey(owner, "phone", "new")).not.toBe(
      rfqDraftStorageKey(
        { tenantId: "tenant-b", userId: "user-a" },
        "phone",
        "new",
      ),
    );
    expect(rfqDraftStorageKey(owner, "phone", "new")).not.toBe(
      rfqDraftStorageKey(owner, "email", "new"),
    );
    expect(rfqDraftStorageKey(owner, "email", "thread-a")).not.toBe(
      rfqDraftStorageKey(owner, "email", "thread-b"),
    );
  });

  it("accepts only an unexpired draft owned by the current tenant and user", () => {
    const raw = JSON.stringify(
      ownedDraftEnvelope(owner, { sourceNotes: "Keep me" }, 100),
    );
    expect(readOwnedDraft(raw, owner, 100 + RFQ_DRAFT_TTL_MS - 1)).toEqual({
      sourceNotes: "Keep me",
    });
    expect(
      readOwnedDraft(raw, { tenantId: "tenant-a", userId: "user-b" }, 101),
    ).toBeNull();
    expect(readOwnedDraft(raw, owner, 100 + RFQ_DRAFT_TTL_MS)).toBeNull();
    expect(readOwnedDraft("{broken", owner, 101)).toBeNull();
  });

  it("physically removes expired and invalid envelopes from storage", () => {
    const values = new Map<string, string>([
      [
        "expired",
        JSON.stringify(ownedDraftEnvelope(owner, { sourceNotes: "old" }, 100)),
      ],
      ["invalid", "{broken"],
    ]);
    const removed: string[] = [];
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      removeItem: (key: string) => {
        removed.push(key);
        values.delete(key);
      },
    };

    expect(
      readOwnedDraftFromStorage(
        storage,
        "expired",
        owner,
        100 + RFQ_DRAFT_TTL_MS,
      ),
    ).toBeNull();
    expect(
      readOwnedDraftFromStorage(storage, "invalid", owner, 101),
    ).toBeNull();
    expect(removed).toEqual(["expired", "invalid"]);
    expect(values.size).toBe(0);
  });

  it("blocks submit until the current scoped draft is durably saved and allows retry with the same submission identity", () => {
    const storageKey = rfqDraftStorageKey(owner, "phone", "new");
    const storedDraft = {
      submissionId: "submission-stays-stable",
      draft: { sourceNotes: "first" },
    };
    const firstMarker = draftPersistenceMarker(storageKey, storedDraft);

    expect(isDraftPersistenceReady(firstMarker, null, false)).toBe(false);
    expect(isDraftPersistenceReady(firstMarker, firstMarker, true)).toBe(false);
    expect(isDraftPersistenceReady(firstMarker, firstMarker, false)).toBe(true);

    const changedMarker = draftPersistenceMarker(storageKey, {
      ...storedDraft,
      draft: { sourceNotes: "changed" },
    });
    expect(isDraftPersistenceReady(changedMarker, firstMarker, false)).toBe(
      false,
    );
    expect(isDraftPersistenceReady(changedMarker, changedMarker, false)).toBe(
      true,
    );
    expect(storedDraft.submissionId).toBe("submission-stays-stable");
  });

  it.each(["ru", "en", "he"] as const)(
    "localizes labels, roles and server issue codes for %s",
    (locale) => {
      const copy = RFQ_INTAKE_COPY[locale];
      expect(copy.heading).toBeTruthy();
      expect(copy.dialogLabel).toBeTruthy();
      expect(roleLabel(copy, "sales_manager")).not.toBe("sales_manager");
      const issueCodes = [
        "REQUIRED",
        "INVALID_UUID",
        "INVALID_DATE",
        "NOT_FOUND_OR_FOREIGN_TENANT",
        "POSITIVE_FINITE_REQUIRED",
        "NON_NEGATIVE_NUMBER_REQUIRED",
        "ROLE_NOT_ASSIGNED",
        "WAITING_CONTEXT_INCOMPLETE",
        "SOURCE_NOT_CONTROLLED",
        "CAPTURE_UNAVAILABLE",
        "UNKNOWN_CODE",
      ];
      for (const code of issueCodes) {
        const message = localizeIntakeIssue(copy, {
          field: "lines[0].quantity",
          code,
          message: "Untrusted backend message",
        });
        expect(message).toBeTruthy();
        expect(message).not.toContain("Untrusted backend message");
      }
    },
  );

  it("explains that RFQ attachment uploads require rfq.write without exposing arbitrary server text", () => {
    const copy = RFQ_INTAKE_COPY.en;

    expect(
      rfqAttachmentUploadFailure(
        403,
        { message: "Missing permission: rfq.write" },
        copy,
      ),
    ).toBe(copy.attachmentRfqPermissionMissing);
    expect(
      rfqAttachmentUploadFailure(
        403,
        {
          code: "MISSING_PERMISSION",
          missingPermissions: ["rfq.write"],
        },
        copy,
      ),
    ).toBe(copy.attachmentRfqPermissionMissing);
    expect(
      rfqAttachmentUploadFailure(
        403,
        { message: "Forbidden" },
        copy,
      ),
    ).toBe(copy.attachmentForbidden);
    expect(
      rfqAttachmentUploadFailure(
        500,
        { message: "internal path C:\\private\\secret" },
        copy,
      ),
    ).toBe(`${copy.attachmentUploadFailed} (500)`);
  });
});

describe('BUG-208 the source selector offers a real choice', () => {
  it('names every channel manual intake can record, in every locale', () => {
    for (const locale of ['ru', 'en', 'he'] as const) {
      const copy = RFQ_INTAKE_COPY[locale];
      // Phone was the only thing an operator could file by hand; an emailed
      // request had to be mislabelled.
      expect(copy.phone).toBeTruthy();
      expect(copy.email).toBeTruthy();
      expect(copy.offline).toBeTruthy();
      expect(new Set([copy.phone, copy.email, copy.offline]).size).toBe(3);
    }
  });
});
