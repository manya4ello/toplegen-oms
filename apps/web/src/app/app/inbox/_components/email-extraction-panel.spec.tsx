import { renderToStaticMarkup } from "react-dom/server";
import React from "react";
import { dict, getDir, type Locale } from "@/lib/i18n";
import {
  EmailExtractionView,
  EmailExtractionPanel,
  type EmailExtractionResult,
} from "./email-extraction-panel";
import { canShowEmailExtraction } from "./email-extraction-visibility";

function savedResult(
  overrides: Partial<EmailExtractionResult> = {},
): EmailExtractionResult {
  return {
    status: "completed",
    generation: 1,
    currentSourceHash: "a".repeat(64),
    sourceSchemaVersion: 2,
    canRefreshSources: false,
    sourceCoverage: {
      status: "complete",
      declaredAttachmentCount: 0,
      representedAttachmentCount: 0,
      unrepresentedAttachmentCount: 0,
      sources: [],
    },
    items: [],
    ...overrides,
  };
}

function ocrResult(): EmailExtractionResult {
  const quote = "SKU: Ж-12 / אב-7 😀\nQuantity: [unreadable]";
  return savedResult({
    canRefreshSources: true,
    sourceCoverage: {
      status: "unknown",
      declaredAttachmentCount: 2,
      representedAttachmentCount: 2,
      unrepresentedAttachmentCount: 0,
      sources: [
        {
          sourceId: "native",
          kind: "attachment",
          fileName: "Native.pdf",
          outcome: "included",
          method: "native_pdf",
          version: "1",
          byteHash: null,
          textHash: null,
          nativeCharCount: 6,
          includedCharCount: 6,
          truncatedCharCount: 0,
          visualCoverage: "unknown",
          windows: [],
        },
        {
          sourceId: "scan",
          kind: "attachment",
          fileName: "מקור_Скан_😀.png",
          outcome: "included",
          method: "provider_response",
          version: "1",
          byteHash: null,
          textHash: null,
          nativeCharCount: quote.length,
          includedCharCount: quote.length,
          truncatedCharCount: 0,
          basis: "ocr_transcription",
          visualCoverage: "unknown",
          ocr: {
            provider: "synthetic-provider",
            model: "synthetic-model",
            responseId: "synthetic-response",
            usage: { status: "unknown", inputTokens: null, outputTokens: null },
            status: "succeeded",
            transcriptHash: "c".repeat(64),
          },
          windows: [],
        },
      ],
    },
    items: [
      {
        id: "ocr-item",
        ordinal: 0,
        rawText: "Ж-12 / אב-7",
        sku: "Ж-12",
        mpn: null,
        brand: null,
        description: null,
        quantity: null,
        unit: null,
        unitPrice: null,
        currencyCode: null,
        confidence: 0.8,
        matchStatus: "not_found",
        matchedProductId: null,
        matchCandidates: [],
        matchCandidatesTruncated: false,
        sourceEvidence: {
          sourceId: "scan",
          windowId: "ocr-window",
          quote,
          start: 0,
          end: quote.length,
          segments: [{ kind: "literal", start: 0, end: quote.length }],
        },
      },
    ],
  });
}

describe("manual email item extraction", () => {
  it.each([
    ["ru", "Транскрипция OCR", "Полнота визуального содержимого не проверена"],
    ["en", "OCR transcription", "Visual coverage is unverified"],
    ["he", "תמלול OCR", "כיסוי התוכן החזותי לא אומת"],
  ] as const)(
    "%s identifies adopted OCR in coverage and its literal quote without invented coordinates",
    (locale, label, uncertainty) => {
      const copy = dict[locale].pages.inbox.extraction;
      const result = ocrResult();
      const html = renderToStaticMarkup(
        <EmailExtractionView result={result} copy={copy} />,
      );
      expect(html.split(label)).toHaveLength(3);
      expect(html.split(uncertainty)).toHaveLength(3);
      expect(html).toContain("מקור_Скан_😀.png");
      expect(html).toContain(result.items[0].sourceEvidence!.quote);
      expect(html).toContain(copy.coverageUnknown);
      for (const coordinate of [copy.page, copy.sheet, copy.row, copy.cell])
        expect(html).not.toContain(`${coordinate}:`);
      expect(html).not.toContain("synthetic-provider");
      expect(html).not.toContain("synthetic-response");
    },
  );

  it.each(["native", "failed", "unavailable", "legacy"] as const)(
    "does not infer adopted OCR from %s metadata, filename or method",
    (scenario) => {
      const receipt = ocrResult();
      const scan = receipt.sourceCoverage.sources[1];
      delete scan.basis;
      scan.fileName = "OCR transcription.png";
      scan.method = "ocr_transcription";
      if (scenario === "native") delete scan.ocr;
      if (scenario === "failed" || scenario === "unavailable") {
        scan.ocr = {
          provider: null,
          model: null,
          responseId: null,
          usage: { status: "unknown", inputTokens: null, outputTokens: null },
          status: scenario === "failed" ? "failed" : "needs_manual",
          failureCode: "ocr_unavailable",
          transcriptHash: null,
        };
      }
      if (scenario === "legacy") {
        receipt.sourceSchemaVersion = null;
        receipt.sourceCoverage.sources = [];
        receipt.items[0].sourceEvidence = null;
      }
      const html = renderToStaticMarkup(
        <EmailExtractionView
          result={receipt}
          copy={dict.ru.pages.inbox.extraction}
        />,
      );
      expect(html).not.toContain("Транскрипция OCR");
      expect(html).not.toContain(
        "Полнота визуального содержимого не проверена",
      );
      expect(html).toContain("Ж-12 / אב-7");
    },
  );

  it.each([
    [
      "ru",
      "дополнительные платные AI-запросы",
      "AI сейчас недоступен для организации.",
      "не отправлялось модели",
    ],
    [
      "en",
      "additional paid AI requests",
      "AI is currently unavailable for this organization.",
      "not sent to a model",
    ],
    [
      "he",
      "בקשות נוספות בתשלום לבינה מלאכותית",
      "בינה מלאכותית אינה זמינה כרגע בארגון.",
      "לא נשלחה למודל",
    ],
  ] as const)(
    "%s discloses additional OCR requests and disabled state makes no historical processing claim",
    (locale, paidRequests, disabled, falseClaim) => {
      const copy = dict[locale].pages.inbox.extraction;
      expect(copy.costNote).toContain("OCR");
      expect(copy.costNote).toContain(paidRequests);
      const html = renderToStaticMarkup(
        <EmailExtractionView
          result={savedResult({ status: "disabled" })}
          copy={copy}
        />,
      );
      expect(html).toContain(disabled);
      expect(html).not.toContain(falseClaim);
    },
  );

  it("shows partial coverage and native evidence before items", () => {
    // API-shaped fixture; this regression also runs against the accepted old view.
    const result = {
      status: "completed",
      generation: 2,
      currentSourceHash: "a".repeat(64),
      sourceSchemaVersion: 2,
      canRefreshSources: true,
      sourceCoverage: {
        status: "partial",
        declaredAttachmentCount: 2,
        representedAttachmentCount: 2,
        unrepresentedAttachmentCount: 0,
        sources: [
          {
            sourceId: "attachment:offer",
            kind: "attachment",
            fileName: "Offer.xlsx",
            outcome: "included",
            method: "native_xlsx",
            version: "1",
            byteHash: null,
            textHash: null,
            nativeCharCount: 8,
            includedCharCount: 8,
            truncatedCharCount: 0,
            windows: [],
          },
          {
            sourceId: "attachment:pending",
            kind: "attachment",
            fileName: "Pending.pdf",
            outcome: "pending",
            reason: "/private/storage/do-not-display",
            method: null,
            version: null,
            byteHash: null,
            textHash: null,
            nativeCharCount: 0,
            includedCharCount: 0,
            truncatedCharCount: 0,
            windows: [],
          },
        ],
      },
      items: [
        {
          id: "native-item",
          ordinal: 0,
          rawText: "ABC-12, 3 pcs",
          sku: "ABC-12",
          mpn: null,
          brand: null,
          description: null,
          quantity: 3,
          unit: "pcs",
          unitPrice: null,
          currencyCode: null,
          confidence: 0.8,
          matchStatus: "not_found",
          matchedProductId: null,
          matchCandidates: [],
          matchCandidatesTruncated: false,
          sourceEvidence: {
            sourceId: "attachment:offer",
            windowId: "window-1",
            quote: "ABC-12\t3",
            start: 0,
            end: 8,
            segments: [
              {
                start: 0,
                end: 6,
                kind: "literal",
                sheet: "Items",
                row: 1,
                cell: "A1",
              },
              {
                start: 7,
                end: 8,
                kind: "literal",
                sheet: "Items",
                row: 1,
                cell: "B1",
              },
            ],
          },
        },
      ],
    } as EmailExtractionResult;
    const html = renderToStaticMarkup(
      <EmailExtractionView
        result={result}
        copy={dict.en.pages.inbox.extraction}
      />,
    );
    expect(html).toContain("Sources partially analyzed");
    expect(html.indexOf("Sources partially analyzed")).toBeLessThan(
      html.indexOf("ABC-12"),
    );
    expect(html).toContain("Offer.xlsx");
    expect(html).toContain("Pending.pdf");
    expect(html).toContain("Pending");
    expect(html).toContain("Sheet:");
    expect(html).toContain("Items");
    expect(html).toContain("A1");
    expect(html).toContain("B1");
    expect(html).toContain("ABC-12\t3");
    expect(html).not.toContain("/private/storage");
  });

  it("is available only for incoming email with catalog read access", () => {
    expect(canShowEmailExtraction("email", "incoming", true)).toBe(true);
    expect(canShowEmailExtraction("email", "outgoing", true)).toBe(false);
    expect(canShowEmailExtraction("telegram", "incoming", true)).toBe(false);
    expect(canShowEmailExtraction("email", "incoming", false)).toBe(false);
  });

  it("renders saved evidence without turning an ambiguous candidate into a confirmed product", () => {
    const result: EmailExtractionResult = {
      ...savedResult({
        sourceSchemaVersion: null,
        sourceCoverage: {
          status: "unknown",
          declaredAttachmentCount: null,
          representedAttachmentCount: 0,
          unrepresentedAttachmentCount: null,
          sources: [],
        },
      }),
      status: "completed",
      items: [
        {
          id: "item-1",
          ordinal: 0,
          rawText: "ABC-123, 10 pcs",
          sku: "ABC-123",
          mpn: null,
          brand: null,
          description: null,
          quantity: 10,
          unit: "pcs",
          unitPrice: null,
          currencyCode: null,
          confidence: 0.8,
          matchStatus: "ambiguous",
          matchedProductId: null,
          matchCandidates: [
            {
              id: "product-1",
              internalCode: "P1",
              defaultName: "Candidate One",
              manufacturerPartNumber: null,
              brandName: null,
              manufacturerName: null,
              score: 0.8,
              matchedBy: ["sku"],
            },
          ],
          matchCandidatesTruncated: false,
        },
      ],
    };
    const html = renderToStaticMarkup(
      <EmailExtractionView
        result={result}
        copy={dict.en.pages.inbox.extraction}
      />,
    );
    expect(html).toContain("ABC-123");
    expect(html).toContain("Candidate One");
    expect(html).toContain("Needs review");
    expect(html).not.toContain("Confirmed product");
  });

  it("does not offer product conversion when analysis is disabled", () => {
    const html = renderToStaticMarkup(
      <EmailExtractionView
        result={savedResult({
          status: "disabled",
          reason: "AI_PROVIDER_NOT_CONFIGURED",
        })}
        copy={dict.en.pages.inbox.extraction}
      />,
    );
    expect(html).toContain("AI is currently unavailable");
    expect(html).not.toContain("Create RFQ");
  });

  it("does not claim catalog absence when no exact identifier matched", () => {
    const html = renderToStaticMarkup(
      <EmailExtractionView
        result={{
          ...savedResult(),
          status: "completed",
          items: [
            {
              id: "item-description-only",
              ordinal: 0,
              rawText: "End mill for aluminum",
              sku: null,
              mpn: null,
              brand: null,
              description: "End mill for aluminum",
              quantity: null,
              unit: null,
              unitPrice: null,
              currencyCode: null,
              confidence: 0.5,
              matchStatus: "not_found",
              matchedProductId: null,
              matchCandidates: [],
              matchCandidatesTruncated: false,
            },
          ],
        }}
        copy={dict.en.pages.inbox.extraction}
      />,
    );
    expect(html).toContain("No exact SKU/MPN match");
    expect(html).not.toContain("Not found in catalog");
  });

  it.each(["ru", "en", "he"] as Locale[])(
    "renders complete, partial and unknown zero-item coverage in %s",
    (locale) => {
      const copy = dict[locale].pages.inbox.extraction;
      for (const status of ["complete", "partial", "unknown"] as const) {
        const result = savedResult({
          sourceCoverage: {
            status,
            declaredAttachmentCount:
              status === "unknown" ? null : status === "complete" ? 0 : 2,
            representedAttachmentCount: 0,
            unrepresentedAttachmentCount:
              status === "unknown" ? null : status === "complete" ? 0 : 2,
            sources: [],
          },
        });
        const html = renderToStaticMarkup(
          <div dir={getDir(locale)}>
            <EmailExtractionView result={result} copy={copy} />
          </div>,
        );
        expect(html).toContain(
          {
            complete: copy.coverageComplete,
            partial: copy.coveragePartial,
            unknown: copy.coverageUnknown,
          }[status],
        );
        expect(html).toContain(
          status === "complete" ? copy.empty : copy.incompleteEmpty,
        );
        expect(html).toContain(`dir="${locale === "he" ? "rtl" : "ltr"}"`);
        if (status === "unknown") {
          expect(html).toContain(copy.unknownCount);
          expect(html).toContain(copy.unknownCoverage);
        } else if (status === "partial")
          expect(html).toContain(
            copy.unrepresentedAttachments.replace("{count}", "2"),
          );
      }
    },
  );

  it("discloses every skipped outcome, unrepresented count and excluded characters without internal details", () => {
    const copy = dict.en.pages.inbox.extraction;
    const outcomes = [
      "included",
      "empty",
      "pending",
      "failed",
      "quarantined",
      "missing",
      "unsupported",
      "needs_ocr",
      "resource_limit",
    ] as const;
    const result = savedResult({
      sourceCoverage: {
        status: "partial",
        declaredAttachmentCount: 10,
        representedAttachmentCount: 9,
        unrepresentedAttachmentCount: 1,
        sources: outcomes.map((outcome, index) => ({
          sourceId: String(index),
          kind: "attachment",
          fileName: `${outcome}.txt`,
          outcome,
          reason: "/srv/private/token-SECRET",
          method: null,
          version: null,
          byteHash: "SECRET-HASH",
          textHash: null,
          nativeCharCount: 120,
          includedCharCount: outcome === "included" ? 100 : 0,
          truncatedCharCount: outcome === "included" ? 20 : 0,
          windows: [],
        })),
      },
    });
    const html = renderToStaticMarkup(
      <EmailExtractionView result={result} copy={copy} />,
    );
    for (const outcome of outcomes)
      expect(html).toContain(copy.sourceOutcomes[outcome]);
    expect(html).toContain("Attachment records: 9; declared: 10");
    expect(html).toContain("Attachments without a source record: 1");
    expect(html).toContain("Included: 100 characters");
    expect(html).toContain("Excluded: 20 characters");
    expect(html).not.toContain("SECRET");
    expect(html).not.toContain("/srv/private");
  });

  it("keeps legacy items visible with an unknown-attachment notice", () => {
    const result = savedResult({
      sourceSchemaVersion: null,
      sourceCoverage: {
        status: "unknown",
        declaredAttachmentCount: null,
        representedAttachmentCount: 0,
        unrepresentedAttachmentCount: null,
        sources: [],
      },
      items: [
        {
          id: "legacy",
          ordinal: 0,
          rawText: "Legacy item",
          sku: null,
          mpn: null,
          brand: null,
          description: null,
          quantity: null,
          unit: null,
          unitPrice: null,
          currencyCode: null,
          confidence: 0.5,
          matchStatus: "not_found",
          matchedProductId: null,
          matchCandidates: [],
          matchCandidatesTruncated: false,
          sourceEvidence: null,
        },
      ],
    });
    const html = renderToStaticMarkup(
      <EmailExtractionView
        result={result}
        copy={dict.en.pages.inbox.extraction}
      />,
    );
    expect(html).toContain("Legacy item");
    expect(html).toContain("Attachment coverage has not been verified.");
    expect(html).toContain("Saved items are from an earlier analysis");
    expect(html).not.toContain("Evidence quote");
    expect(html).not.toContain("Analyze current sources");
    expect(html).not.toContain("Create RFQ");
  });

  it.each([
    "no_text",
    "source_changed",
    "processing",
    "failed",
    "not_started",
    "disabled",
  ] as const)(
    "shows coverage before the %s state and hides retained items",
    (status) => {
      const result = savedResult({
        status,
        items: [
          {
            id: "retained-old",
            rawText: "MUST-NOT-BE-CURRENT",
          } as EmailExtractionResult["items"][number],
        ],
      });
      const html = renderToStaticMarkup(
        <EmailExtractionView
          result={result}
          copy={dict.en.pages.inbox.extraction}
        />,
      );
      expect(html).toContain("All sources analyzed");
      expect(html).not.toContain("MUST-NOT-BE-CURRENT");
    },
  );

  it("renders only actual literal locations and safely displays long untrusted text", () => {
    const fileName = `<img src=x onerror=alert(1)>${"long-name-".repeat(30)}.csv`;
    const result = savedResult({
      sourceCoverage: {
        status: "complete",
        declaredAttachmentCount: 1,
        representedAttachmentCount: 1,
        unrepresentedAttachmentCount: 0,
        sources: [
          {
            sourceId: "csv",
            kind: "attachment",
            fileName,
            outcome: "included",
            method: "native_csv",
            version: "1",
            byteHash: null,
            textHash: null,
            nativeCharCount: 10,
            includedCharCount: 10,
            truncatedCharCount: 0,
            windows: [],
          },
        ],
      },
      items: [
        {
          id: "csv-item",
          ordinal: 0,
          rawText: "<script>alert(1)</script>",
          sku: null,
          mpn: null,
          brand: null,
          description: null,
          quantity: null,
          unit: null,
          unitPrice: null,
          currencyCode: null,
          confidence: 0.5,
          matchStatus: "not_found",
          matchedProductId: null,
          matchCandidates: [],
          matchCandidatesTruncated: false,
          sourceEvidence: {
            sourceId: "csv",
            windowId: "w",
            start: 0,
            end: 10,
            quote: "<b>CSV fact</b>",
            segments: [
              {
                start: 0,
                end: 2,
                kind: "scaffold",
                sheet: "FAKE-SHEET",
                cell: "Z99",
              },
              { start: 2, end: 10, kind: "literal" },
            ],
          },
        },
      ],
    });
    const html = renderToStaticMarkup(
      <EmailExtractionView
        result={result}
        copy={dict.en.pages.inbox.extraction}
      />,
    );
    expect(html).toContain("&lt;img");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("&lt;b&gt;CSV fact&lt;/b&gt;");
    expect(html).toContain("[overflow-wrap:anywhere]");
    expect(html).toContain('dir="auto"');
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("FAKE-SHEET");
    expect(html).not.toContain("Z99");
    expect(html).not.toContain("Page:");
    expect(html).not.toContain("Cell:");
  });

  it("shows the verified PDF page without inventing spreadsheet coordinates", () => {
    const item: EmailExtractionResult["items"][number] = {
      id: "pdf",
      ordinal: 0,
      rawText: "PDF item",
      sku: null,
      mpn: null,
      brand: null,
      description: null,
      quantity: null,
      unit: null,
      unitPrice: null,
      currencyCode: null,
      confidence: 0.5,
      matchStatus: "not_found",
      matchedProductId: null,
      matchCandidates: [],
      matchCandidatesTruncated: false,
      sourceEvidence: {
        sourceId: "pdf",
        windowId: "w",
        start: 0,
        end: 8,
        quote: "PDF item",
        segments: [{ kind: "literal", start: 0, end: 8, page: 4 }],
      },
    };
    const html = renderToStaticMarkup(
      <EmailExtractionView
        result={savedResult({ items: [item] })}
        copy={dict.en.pages.inbox.extraction}
      />,
    );
    expect(html).toContain("Page: 4");
    expect(html).not.toContain("Sheet:");
    expect(html).not.toContain("Cell:");
  });
});

describe("attachment-only extraction receipt", () => {
  it("keeps the empty body outcome and attributes the evidence quote to the attachment that held it", () => {
    const copy = dict.en.pages.inbox.extraction;
    const item = ocrResult().items[0]!;
    const result = savedResult({
      sourceCoverage: {
        status: "complete",
        declaredAttachmentCount: 1,
        representedAttachmentCount: 1,
        unrepresentedAttachmentCount: 0,
        sources: [
          {
            sourceId: "body", kind: "body", outcome: "empty", method: "body", version: "1",
            byteHash: null, textHash: null, nativeCharCount: 0, includedCharCount: 0,
            truncatedCharCount: 0, windows: [],
          },
          {
            sourceId: "attachment:offer", kind: "attachment", fileName: "Offer.xlsx",
            outcome: "included", method: "native_xlsx", version: "1", byteHash: null,
            textHash: null, nativeCharCount: 8, includedCharCount: 8,
            truncatedCharCount: 0, windows: [],
          },
        ],
      },
      items: [
        {
          ...item,
          sourceEvidence: {
            sourceId: "attachment:offer", windowId: "native-1", quote: "ABC-12\t3",
            start: 0, end: 8, segments: [{ kind: "literal", start: 0, end: 8 }],
          },
        },
      ],
    });

    const html = renderToStaticMarkup(
      <EmailExtractionView result={result} copy={copy} />,
    );

    expect(html).toContain(`${copy.bodySource}`);
    expect(html).toContain(copy.sourceOutcomes.empty);
    expect(html).toMatch(new RegExp(`${copy.evidence}: <bdi>Offer.xlsx</bdi>`));
    expect(html).toContain("ABC-12\t3");
    // The empty body must not turn the saved items into a "no text" result.
    expect(html).not.toContain(copy.noText);
  });
});

describe("advisory catalog and sender proposals", () => {
  const copy = dict.en.pages.inbox.extraction;
  function proposal(overrides: Record<string, unknown> = {}) {
    return {
      id: "proposal",
      ordinal: 0,
      rawText: "End mill",
      sku: null,
      mpn: null,
      brand: null,
      description: "End mill",
      quantity: null,
      unit: null,
      unitPrice: null,
      currencyCode: null,
      confidence: 0.75,
      matchStatus: "ambiguous",
      matchedProductId: null,
      matchCandidates: [],
      matchCandidatesTruncated: false,
      ...overrides,
    } as EmailExtractionResult["items"][number];
  }
  it.each([
    ["evaluated", "exact", "matched", "Exact identifier match"],
    ["evaluated", "exact", "ambiguous", "Multiple exact matches"],
    ["evaluated", "fuzzy", "matched", "Description/brand match"],
    ["evaluated", "fuzzy", "ambiguous", "Needs review"],
    ["evaluated", "fuzzy", "not_found", "No candidate in bounded search"],
    ["unknown", null, "not_found", "Matching was not completed"],
    ["suppressed", null, "not_found", "Identifier suppressed by tenant policy"],
  ])("shows %s/%s/%s uncertainty", (outcome, method, matchStatus, label) => {
    const item = proposal({
      matchStatus,
      matchedProductId: matchStatus === "matched" ? "p" : null,
      matching: {
        schemaVersion: 1,
        outcome,
        method,
        coverage: "bounded_token_search",
        matchConfidence: 0.91,
        truncated: true,
      },
    });
    const html = renderToStaticMarkup(
      <EmailExtractionView
        result={savedResult({ items: [item] })}
        copy={copy}
      />,
    );
    expect(html).toContain(label);
    expect(html).toContain("Extraction confidence: 75%");
    if (outcome === "evaluated")
      expect(html).toContain("Match confidence: 91%");
    expect(html).not.toContain("Confirmed product");
  });
  it.each([
    ["matched", "exact", null, "Exact sender mailbox"],
    ["ambiguous", "exact", null, "Duplicate exact contacts"],
    ["ambiguous", "domain", null, "Shared sender domain"],
    ["not_found", "domain", null, "No sender candidate in the checked data"],
    [
      "not_evaluated",
      null,
      "companies_permission_required",
      "Sender matching was not evaluated",
    ],
    ["unavailable", null, "sender_changed", "Sender changed after analysis"],
    [
      "unknown",
      "exact",
      "current_crm_changed",
      "Sender evidence is incomplete or changed",
    ],
  ])("shows projected sender %s/%s", (status, method, reason, label) => {
    const matching = {
      schemaVersion: 1,
      sender: { status, method, reason, candidates: [] },
      staleness: { status: "current", reasons: [] },
    };
    const html = renderToStaticMarkup(
      <EmailExtractionView
        result={savedResult({ matching } as never)}
        copy={copy}
      />,
    );
    expect(html).toContain(label);
    expect(html).not.toContain("companies_permission_required");
    expect(html).not.toContain("Choose company");
  });
  it("keeps matching staleness separate from source changes and failed AI ordering", () => {
    const matching = {
      schemaVersion: 1,
      sender: {
        status: "not_evaluated",
        reason: "companies_permission_required",
      },
      staleness: {
        status: "stale",
        reasons: ["policy_changed", "matcher_version_changed"],
      },
      rerank: {
        status: "failed",
        usage: { status: "unknown", inputTokens: null, outputTokens: null },
        estimatedCostUsd: null,
      },
    };
    const html = renderToStaticMarkup(
      <EmailExtractionView
        result={savedResult({ matching } as never)}
        copy={copy}
      />,
    );
    expect(html).toContain("Matching proposals are outdated");
    expect(html).toContain("Tenant policy changed");
    expect(html).toContain("Matcher version changed");
    expect(html).toContain("AI ordering failed; original candidates retained");
    expect(html).toContain("Usage or cost is unknown");
    expect(html).not.toContain(copy.sourceChanged);
  });
  it.each(["not_evaluated", "unavailable", "domain"])(
    "does not disclose contact details from %s projection",
    (state) => {
      const sender = {
        status: state === "domain" ? "ambiguous" : state,
        method: state === "domain" ? "domain" : "exact",
        reason: state === "unavailable" ? "sender_changed" : null,
        candidates: [
          {
            companyId: "company",
            companyDisplayName: "Visible company",
            contactId: "PRIVATE-CONTACT-ID",
            contactName: "PRIVATE-CONTACT-NAME",
            email: "PRIVATE-EMAIL",
            matchedBy: ["company_domain"],
          },
        ],
      };
      const matching = {
        schemaVersion: 1,
        sender,
        staleness: { status: "current", reasons: [] },
      };
      const html = renderToStaticMarkup(
        <EmailExtractionView
          result={savedResult({ matching } as never)}
          copy={copy}
        />,
      );
      expect(html).not.toContain("PRIVATE-");
      if (state !== "domain") expect(html).not.toContain("Visible company");
      else expect(html).toContain("Visible company");
    },
  );
});

// Real event handlers and network boundary, using existing hook-harness style.
// This is not DOM, PostgreSQL or provider evidence; browser proof is separate.
describe("explicit optional ordering request", () => {
  const previousFetch = global.fetch;
  afterEach(() => {
    global.fetch = previousFetch;
    jest.restoreAllMocks();
  });
  function harness(canRun = true) {
    const state: unknown[] = [],
      refs: unknown[] = [];
    let si = 0,
      ri = 0;
    jest.spyOn(React, "useState").mockImplementation(((initial: unknown) => {
      const i = si++;
      if (!(i in state)) state[i] = initial;
      return [
        state[i],
        (value: unknown) => {
          state[i] = typeof value === "function" ? value(state[i]) : value;
        },
      ];
    }) as never);
    jest.spyOn(React, "useRef").mockImplementation(((initial: unknown) => {
      const i = ri++;
      return refs[i] ?? (refs[i] = { current: initial });
    }) as never);
    const effects: Array<() => void | (() => void)> = [];
    jest
      .spyOn(React, "useEffect")
      .mockImplementation(((effect: () => void | (() => void)) => {
        effects.push(effect);
      }) as never);
    jest.spyOn(React, "useId").mockReturnValue("panel-test");
    const element = EmailExtractionPanel({
      threadId: "t",
      messageId: "m",
      copy: dict.en.pages.inbox.extraction,
      canRun,
      canReview: true,
      canReadCompanies: false,
    } as Parameters<typeof EmailExtractionPanel>[0]);
    function render() {
      si = 0;
      ri = 0;
      return (element.type as Function)(element.props);
    }
    function nodes(tree: any): any[] {
      return !tree?.props
        ? []
        : [tree, ...[tree.props.children].flat(Infinity).flatMap(nodes)];
    }
    function find(type: string, label?: string) {
      const node = nodes(render()).find(
        (n) =>
          n.type === type &&
          (!label ||
            n.props.children === label ||
            n.props["aria-label"] === label),
      );
      if (!node) throw new Error(`Missing ${type}: ${label}`);
      return node.props;
    }
    async function settle() {
      for (let i = 0; i < 20; i++) await Promise.resolve();
      return render();
    }
    // Runs the registered effects' cleanups, as React does when the message
    // is replaced by another one (the session is keyed by its endpoint).
    function unmount() {
      for (const effect of effects) effect()?.();
    }
    return { element, render, find, nodes, settle, unmount };
  }
  const response = (result: EmailExtractionResult, status = 200) =>
    new Response(JSON.stringify(result), { status });
  it("opens durable manual review for a reviewer without AI permission", async () => {
    global.fetch = jest.fn().mockResolvedValue(response(savedResult()));
    const h = harness(false);
    h.find("button", "Items in email").onClick();
    await h.settle();
    expect(renderToStaticMarkup(h.render())).toContain("Review decisions");
    expect(
      h
        .nodes(h.render())
        .some(
          (node) =>
            node.type === "button" && node.props.children === "Detect items",
        ),
    ).toBe(false);
  });
  it.each([false, true])(
    "sends the captured rerank option once: %s",
    async (selected) => {
      const fetcher = jest
        .fn()
        .mockResolvedValueOnce(response(savedResult({ status: "not_started" })))
        .mockResolvedValueOnce(response(savedResult()));
      global.fetch = fetcher;
      const h = harness();
      h.find("button", "Items in email").onClick();
      await h.settle();
      expect(h.find("input").checked).toBe(false);
      if (selected) h.find("input").onChange({ target: { checked: true } });
      h.find("button", "Detect items").onClick();
      await h.settle();
      expect(fetcher.mock.calls.map(([, options]) => options.method)).toEqual([
        "GET",
        "POST",
      ]);
      expect(fetcher.mock.calls[1][1].body).toBe(
        selected ? '{"rerank":true}' : undefined,
      );
    },
  );
  it.each(["conflict", "lost_ack"])(
    "recovers %s with exactly one GET and no paid replay",
    async (failure) => {
      const fetcher = jest
        .fn()
        .mockResolvedValueOnce(
          response(savedResult({ canRefreshMatching: true } as never)),
        );
      if (failure === "conflict")
        fetcher.mockResolvedValueOnce(response(savedResult(), 409));
      else fetcher.mockRejectedValueOnce(new Error("lost ack"));
      fetcher.mockResolvedValueOnce(response(savedResult()));
      global.fetch = fetcher;
      const h = harness();
      h.find("button", "Items in email").onClick();
      await h.settle();
      h.find("input").onChange({ target: { checked: true } });
      h.find("button", "Analyze current sources").onClick();
      await h.settle();
      expect(fetcher.mock.calls.map(([, options]) => options.method)).toEqual([
        "GET",
        "POST",
        "GET",
      ]);
      expect(JSON.parse(fetcher.mock.calls[1][1].body)).toEqual({
        mode: "refresh_sources",
        expectedGeneration: 1,
        expectedSourceHash: "a".repeat(64),
        rerank: true,
      });
    },
  );
  it("resets ordering on close and offers no paid control to a reader", async () => {
    global.fetch = jest
      .fn()
      .mockImplementation(() =>
        Promise.resolve(response(savedResult({ status: "not_started" }))),
      );
    const h = harness();
    h.find("button", "Items in email").onClick();
    await h.settle();
    h.find("input").onChange({ target: { checked: true } });
    h.find("button", "Items in email").onClick();
    h.find("button", "Items in email").onClick();
    await h.settle();
    expect(h.find("input").checked).toBe(false);
    jest.restoreAllMocks();
    const reader = harness(false);
    reader.find("button", "Items in email").onClick();
    await reader.settle();
    expect(
      reader.nodes(reader.render()).filter((n) => n.type === "input"),
    ).toHaveLength(0);
    expect(
      (global.fetch as jest.Mock).mock.calls.every(
        ([, options]) => options.method === "GET",
      ),
    ).toBe(true);
  });

  describe("request lifecycle: no automatic paid replay, no stale response wins", () => {
    const copy = dict.en.pages.inbox.extraction;
    const refreshable = (overrides: Partial<EmailExtractionResult> = {}) =>
      savedResult({ canRefreshSources: true, ...overrides });
    const withRawText = (rawText: string) => {
      const item = ocrResult().items[0]!;
      return savedResult({ items: [{ ...item, rawText }] });
    };
    const deferred = () => {
      let resolve!: (value: Response) => void;
      const promise = new Promise<Response>((done) => {
        resolve = done;
      });
      return { promise, resolve };
    };
    const methods = (fetcher: jest.Mock) =>
      fetcher.mock.calls.map(([, options]) => options.method);
    const html = (h: { render: () => unknown }) =>
      renderToStaticMarkup(h.render() as React.ReactElement);

    it("after a 409 the next analysis needs another click and uses the reloaded version", async () => {
      const fetcher = jest
        .fn()
        .mockResolvedValueOnce(response(refreshable({ generation: 3 })))
        .mockResolvedValueOnce(response(savedResult(), 409))
        .mockResolvedValueOnce(
          response(
            refreshable({ generation: 4, currentSourceHash: "b".repeat(64) }),
          ),
        )
        .mockResolvedValueOnce(response(savedResult({ generation: 5 })));
      global.fetch = fetcher;
      const h = harness();
      h.find("button", "Items in email").onClick();
      await h.settle();
      h.find("button", copy.analyzeCurrentSources).onClick();
      await h.settle();
      expect(html(h)).toContain(copy.conflictRecovered);
      expect(methods(fetcher)).toEqual(["GET", "POST", "GET"]);
      h.find("button", copy.analyzeCurrentSources).onClick();
      await h.settle();
      expect(methods(fetcher)).toEqual(["GET", "POST", "GET", "POST"]);
      expect(JSON.parse(fetcher.mock.calls[3][1].body)).toEqual({
        mode: "refresh_sources",
        expectedGeneration: 4,
        expectedSourceHash: "b".repeat(64),
      });
    });

    it("a failed conflict recovery shows the failure and issues no second GET or POST", async () => {
      const fetcher = jest
        .fn()
        .mockResolvedValueOnce(response(refreshable()))
        .mockResolvedValueOnce(response(savedResult(), 409))
        .mockResolvedValueOnce(new Response("{}", { status: 503 }));
      global.fetch = fetcher;
      const h = harness();
      h.find("button", "Items in email").onClick();
      await h.settle();
      h.find("button", copy.analyzeCurrentSources).onClick();
      await h.settle();
      expect(methods(fetcher)).toEqual(["GET", "POST", "GET"]);
      expect(html(h)).toContain(copy.runFailed);
      expect(h.find("button", copy.refresh)).toBeTruthy();
      await h.settle();
      expect(fetcher).toHaveBeenCalledTimes(3);
    });

    it("two clicks in one task send one analysis built from the displayed version", async () => {
      const gate = deferred();
      const fetcher = jest
        .fn()
        .mockResolvedValueOnce(
          response(
            refreshable({ generation: 0, currentSourceHash: "c".repeat(64) }),
          ),
        )
        .mockReturnValueOnce(gate.promise);
      global.fetch = fetcher;
      const h = harness();
      h.find("button", "Items in email").onClick();
      await h.settle();
      h.find("button", copy.analyzeCurrentSources).onClick();
      h.find("button", copy.analyzeCurrentSources).onClick();
      await h.settle();
      gate.resolve(response(savedResult({ generation: 1 })));
      await h.settle();
      expect(methods(fetcher)).toEqual(["GET", "POST"]);
      expect(JSON.parse(fetcher.mock.calls[1][1].body)).toEqual({
        mode: "refresh_sources",
        expectedGeneration: 0,
        expectedSourceHash: "c".repeat(64),
      });
    });

    it("reopening a completed result only reads: no POST", async () => {
      const fetcher = jest
        .fn()
        .mockImplementation(() => Promise.resolve(response(savedResult())));
      global.fetch = fetcher;
      const h = harness();
      h.find("button", "Items in email").onClick();
      await h.settle();
      h.find("button", "Items in email").onClick();
      h.find("button", "Items in email").onClick();
      await h.settle();
      expect(methods(fetcher)).toEqual(["GET", "GET"]);
    });

    it("the first analysis and a retry after failure POST with no body; a running analysis offers only a read", async () => {
      const fetcher = jest
        .fn()
        .mockResolvedValueOnce(response(savedResult({ status: "not_started" })))
        .mockResolvedValueOnce(response(savedResult({ status: "failed" })))
        .mockResolvedValueOnce(response(savedResult({ status: "processing" })))
        .mockResolvedValueOnce(response(savedResult()));
      global.fetch = fetcher;
      const h = harness();
      h.find("button", "Items in email").onClick();
      await h.settle();
      h.find("button", copy.analyze).onClick();
      await h.settle();
      expect(html(h)).toContain(copy.failed);
      h.find("button", copy.analyze).onClick();
      await h.settle();
      expect(html(h)).toContain(copy.processing);
      expect(
        h
          .nodes(h.render())
          .some((n) => n.type === "button" && n.props.children === copy.analyze),
      ).toBe(false);
      h.find("button", copy.refresh).onClick();
      await h.settle();
      expect(methods(fetcher)).toEqual(["GET", "POST", "POST", "GET"]);
      for (const index of [1, 2]) {
        expect(fetcher.mock.calls[index][1].body).toBeUndefined();
        expect(fetcher.mock.calls[index][1].headers).toBeUndefined();
      }
    });

    it("closing and reopening ignores the first late GET and shows the newer result", async () => {
      const late = deferred();
      const fetcher = jest
        .fn()
        .mockReturnValueOnce(late.promise)
        .mockResolvedValueOnce(response(withRawText("FRESH-RESULT")));
      global.fetch = fetcher;
      const h = harness();
      h.find("button", "Items in email").onClick();
      h.find("button", "Items in email").onClick();
      h.find("button", "Items in email").onClick();
      await h.settle();
      late.resolve(response(withRawText("STALE-CLOSED-MESSAGE")));
      await h.settle();
      expect(html(h)).toContain("FRESH-RESULT");
      expect(html(h)).not.toContain("STALE-CLOSED-MESSAGE");
      expect(fetcher).toHaveBeenCalledTimes(2);
    });

    it("closing during an analysis ignores its late 409 and sends no recovery request", async () => {
      const late = deferred();
      const fetcher = jest
        .fn()
        .mockResolvedValueOnce(response(refreshable()))
        .mockReturnValueOnce(late.promise);
      global.fetch = fetcher;
      const h = harness();
      h.find("button", "Items in email").onClick();
      await h.settle();
      h.find("button", copy.analyzeCurrentSources).onClick();
      await h.settle();
      h.find("button", "Items in email").onClick();
      late.resolve(response(savedResult(), 409));
      await h.settle();
      expect(methods(fetcher)).toEqual(["GET", "POST"]);
      expect(html(h)).not.toContain(copy.conflictRecovered);
    });

    it("a late response cannot reach a session that was replaced by another message", async () => {
      const late = deferred();
      global.fetch = jest.fn().mockReturnValueOnce(late.promise);
      const h = harness();
      h.find("button", "Items in email").onClick();
      await h.settle();
      h.unmount();
      late.resolve(response(withRawText("OTHER-MESSAGE-STALE")));
      await h.settle();
      expect(html(h)).not.toContain("OTHER-MESSAGE-STALE");
    });

    it("each message gets its own session, so state never carries over to another message", () => {
      const props = {
        threadId: "t",
        copy,
        canRun: true,
      } as Parameters<typeof EmailExtractionPanel>[0];
      const first = EmailExtractionPanel({ ...props, messageId: "m1" });
      const same = EmailExtractionPanel({ ...props, messageId: "m1" });
      const other = EmailExtractionPanel({ ...props, messageId: "m2" });
      expect(first.key).toBe(same.key);
      expect(first.key).not.toBe(other.key);
    });
  });
});
