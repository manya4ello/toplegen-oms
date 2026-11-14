import { renderToStaticMarkup } from "react-dom/server";
import { dict } from "@/lib/i18n";
import { UploadedSupplierResponseWorkspace } from "./uploaded-supplier-response-workspace";

const inquiry = {
  id: "11111111-1111-4111-8111-111111111111",
  inquiryNo: "INQ-42",
  status: "sent" as const,
  deliveryState: "sent" as const,
  supplierCompanyId: "22222222-2222-4222-8222-222222222222",
  supplierCompanyName: "Supplier",
  sourceRfqId: "33333333-3333-4333-8333-333333333333",
  sourceRfqNo: "RFQ-42",
  deadlineAt: null,
  updatedAt: "2026-07-12T10:00:00.000Z",
  lines: [
    {
      id: "44444444-4444-4444-8444-444444444444",
      lineNo: 1,
      requestedText: "Drill 10 mm",
      quantity: 10,
      uom: "pcs",
      requestedDueDate: null,
      supplierProductCode: "SUP-10",
    },
  ],
};

describe("uploaded supplier response workspace", () => {
  it.each(["ru", "en", "he"] as const)(
    "renders localized permission-aware access for %s",
    (locale) => {
      const copy =
        dict[locale].pages.procurementInquiryDelivery.uploadedResponse;
      const reviewCopy = dict[locale].pages.inbox.supplierOfferReview;
      const writable = renderToStaticMarkup(
        <UploadedSupplierResponseWorkspace
          inquiryContext={inquiry}
          locale={locale}
          copy={copy}
          reviewCopy={reviewCopy}
          canCapture
          storageScope={{ tenantId: "tenant", userId: "buyer" }}
        />,
      );
      const readOnly = renderToStaticMarkup(
        <UploadedSupplierResponseWorkspace
          inquiryContext={inquiry}
          locale={locale}
          copy={copy}
          reviewCopy={reviewCopy}
          canCapture={false}
          storageScope={{ tenantId: "tenant", userId: "viewer" }}
        />,
      );

      expect(writable).toContain(copy.heading);
      expect(writable).toContain(`>${copy.open}</button>`);
      expect(writable).not.toContain(copy.readOnly);
      expect(readOnly).toContain(copy.heading);
      expect(readOnly).toContain(copy.readOnly);
      expect(readOnly).not.toContain(`>${copy.open}</button>`);
    },
  );

  it("renders a server-recovered reviewed upload without browser storage", () => {
    const copy = dict.en.pages.procurementInquiryDelivery.uploadedResponse;
    const reviewCopy = dict.en.pages.inbox.supplierOfferReview;
    const revision = {
      id: "revision-reviewed",
      responseId: "response-reviewed",
      version: 2,
      kind: "manual_correction",
      status: "reviewed",
      supersedesRevisionId: null,
      supplierReference: "SUP-42",
      currencyCode: "USD",
      validUntil: null,
      leadTimeDays: 7,
      paymentTerms: null,
      incoterm: null,
      notes: null,
      createdAt: "2026-07-12T10:05:00.000Z",
      lines: [],
    };
    const reviewed = {
      revision,
      offer: {
        id: "offer-reviewed",
        offerNo: "OFF-42",
        status: "reviewed",
        inquiryId: inquiry.id,
        demandGroupId: "group-reviewed",
      },
    };
    const html = renderToStaticMarkup(
      <UploadedSupplierResponseWorkspace
        inquiryContext={inquiry}
        locale="en"
        copy={copy}
        reviewCopy={reviewCopy}
        canCapture
        storageScope={{ tenantId: "tenant", userId: "new-browser" }}
        initialRecovery={
          {
            kind: "uploaded",
            draft: {
              sourceChannel: "file",
              sourceOccurredAt: "2026-07-12T10:00:00.000Z",
              sourceExternalId: "upload-42",
              senderSnapshot: "Supplier desk",
              attestationNote: "Uploaded from supplier email.",
              files: [
                {
                  name: "offer.pdf",
                  size: 2048,
                  type: "application/pdf",
                  lastModified: 0,
                },
              ],
            },
            capture: {
              responseId: "response-reviewed",
              inquiryId: inquiry.id,
              sourceChannel: "file",
              sourceOccurredAt: "2026-07-12T10:00:00.000Z",
              evidenceManifestHash: "manifest-reviewed",
              taskId: "task-reviewed",
              fileCount: 1,
              parse: {
                id: "response-reviewed",
                inquiryId: inquiry.id,
                sourceThreadId: null,
                sourceMessageId: null,
                parseStatus: "parsed",
                parseFailure: null,
                createdAt: "2026-07-12T10:01:00.000Z",
                latestRevision: revision,
              },
              reviewed,
              replayed: true,
            },
          } as never
        }
      />,
    );

    expect(html).toContain(copy.reviewed);
    expect(html).toContain(reviewCopy.openComparison);
    expect(html).not.toContain(`>${copy.open}</button>`);
  });
});
