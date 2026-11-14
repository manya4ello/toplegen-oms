import {
  defaultUploadedResponseDraft,
  prepareUploadedResponseSubmission,
  recoverUploadedResponseView,
  validateUploadedResponseDraft,
} from "./uploaded-supplier-response-model";
import type { UploadedSupplierResponseResult } from "@/lib/domain";

describe("uploaded supplier response model", () => {
  it("keeps the same operation key for an unchanged lost-response retry", () => {
    const draft = {
      ...defaultUploadedResponseDraft(),
      sourceOccurredAt: "2026-07-12T08:30:00.000Z",
      senderSnapshot: "Supplier desk",
      attestationNote: "Received from the supplier and checked by purchasing.",
      files: [
        {
          name: "offer.pdf",
          size: 1024,
          type: "application/pdf",
          lastModified: 1,
        },
      ],
    };
    const first = prepareUploadedResponseSubmission(null, draft, () => "key-1");
    const replay = prepareUploadedResponseSubmission(
      first,
      draft,
      () => "key-2",
    );
    expect(replay).toBe(first);
  });

  it("rejects missing provenance and an empty file set", () => {
    expect(
      validateUploadedResponseDraft({
        ...defaultUploadedResponseDraft(),
        sourceOccurredAt: "",
      }).map((issue) => issue.code),
    ).toEqual([
      "SENDER_REQUIRED",
      "ATTESTATION_REQUIRED",
      "SOURCE_DATE_REQUIRED",
      "FILES_REQUIRED",
    ]);
  });

  it("restores an already reviewed replay as comparison-ready instead of a dead-end draft", () => {
    const revision = { id: "revision", status: "reviewed" };
    const reviewed = {
      offer: { id: "offer", demandGroupId: "demand-group" },
    };

    expect(
      recoverUploadedResponseView({
        parse: { latestRevision: revision },
        reviewed,
      } as unknown as UploadedSupplierResponseResult),
    ).toEqual({ revision, reviewed });
  });
});
