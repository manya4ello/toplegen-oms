/** @jest-environment jsdom */
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { webcrypto } from "node:crypto";
import { dict } from "@/lib/i18n";
import { installBrowserShims, jsonResponse } from "@/test-support/dom-shims.test";
import { EmailExtractionReview, ReviewEvidence } from "./email-extraction-review";
import type { ReviewDocument, ReviewFacts, ReviewHistory, ReviewResponse } from "./email-extraction-review-model";

// The actions panel below the review reads the locale from the app provider; it is not under test here.
jest.mock("@/components/providers", () => ({ useLocale: () => ({ locale: "en" }) }));

type Doc = ReviewResponse & ReviewDocument;
const ITEM = "11111111-1111-1111-1111-111111111111";
const PROPOSAL = "33333333-3333-3333-3333-333333333333";
const ENDPOINT = "/api/proxy/extraction";
const en = dict.en.pages.inbox.extraction.review;
const facts: ReviewFacts = {
  sku: "SKU_אב_Ж",
  mpn: null,
  brand: null,
  description: "End mill",
  quantity: "99999999999999.1234",
  unit: null,
  unitPrice: "999999999999.123456",
  currencyCode: null,
};

/** One corrected item with a product proposal and one server history row. */
function review(): Doc {
  const saved = { ...facts, quantity: "3.0000" };
  const row = {
    revision: 1,
    operationId: "44444444-4444-4444-8444-444444444444",
    actorId: "server-actor",
    actorPrincipalType: "user",
    createdAt: "2026-10-11T12:00:00.000Z",
    target: { kind: "item", itemId: ITEM },
    before: { itemId: ITEM, revision: 0, disposition: "unreviewed", facts, productChoice: { kind: "unresolved" }, reason: null },
    after: { itemId: ITEM, revision: 1, disposition: "corrected", facts: saved, productChoice: { kind: "unresolved" }, reason: "Corrected from quote" },
    changedCategories: ["fact_fields"],
  };
  return {
    schemaVersion: 1,
    status: "saved",
    reviewId: "review",
    jobId: "job",
    generation: 4,
    revision: 1,
    currentGeneration: 4,
    sourceHash: "a".repeat(64),
    originalSourceHash: "a".repeat(64),
    sourceSchemaVersion: 2,
    historical: false,
    eligibility: { canReview: true, sourceFresh: true, reason: null },
    original: {
      completedAt: "2026-10-11T12:00:00.000Z",
      promptVersion: "extract-v1",
      provider: { code: "synthetic", model: "fixture-model" },
      inputCharCount: 40,
      inputTruncated: false,
      items: [
        {
          ...facts,
          id: ITEM,
          ordinal: 0,
          rawText: "<script>אבЖ😀</script>",
          confidence: 0.8,
          matchStatus: "not_found",
          matchedProduct: null,
          candidates: [],
          sourceEvidence: { sourceId: "body", windowId: "window", quote: "Exact quote אבЖ😀", segments: [] },
        },
      ],
      sourceCoverage: { status: "unknown", sources: [] },
      matching: {
        policy: null,
        staleness: { status: "current", reasons: [] },
        sender: { status: "not_evaluated", reason: "companies_permission_required" },
      },
    },
    state: {
      items: [{ itemId: ITEM, revision: 1, disposition: "corrected", facts: saved, productChoice: { kind: "unresolved" }, reason: "Corrected from quote" }],
      counterparty: { status: "withheld" },
    },
    proposals: [
      {
        id: PROPOSAL,
        kind: "product",
        itemId: ITEM,
        revision: 3,
        status: "proposed",
        payload: { kind: "product", value: { name: "Proposed <tool>", sku: null, mpn: null, brand: null, description: null, unit: null } },
      },
    ],
    history: [row],
    nextHistoryCursor: null,
    generations: [{ generation: 4, revision: 1, completedAt: null, sourceSchemaVersion: 2, historical: false }],
    nextGenerationCursor: null,
    operation: null,
    quality: {
      generation: 4,
      extracted: 4,
      unreviewed: 1,
      confirmed: 1,
      corrected: 1,
      rejected: 1,
      reviewed: 3,
      accepted: 2,
      factFieldCorrections: 1,
      productOverrides: 0,
      catalogResolutions: 0,
      productProposals: 1,
      coverage: 0.75,
      unchangedConfirmationRate: 1 / 3,
      correctionRate: 1 / 3,
      rejectionRate: 1 / 3,
      acceptedMentionRate: 2 / 3,
      evidence: "saved_generation_decisions",
    },
  } as unknown as Doc;
}

const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const visibleCompany = (name: string, revision = 1) =>
  ({
    revision,
    choice: { kind: "company", companyId: "company-1", contactId: null, selection: "manual", company: { id: "company-1", displayName: name } },
    reason: `Reason of ${name}`,
  }) as Doc["state"]["counterparty"];
const withCompany = (doc: Doc, name = "Visible company A", revision = doc.revision): Doc => {
  doc.state.counterparty = visibleCompany(name, revision);
  return doc;
};
const companyHistoryRow = (doc: Doc, revision: number, name: string): ReviewHistory =>
  ({ ...doc.history[0]!, revision, target: { kind: "counterparty" }, before: visibleCompany(name), after: visibleCompany(name) }) as ReviewHistory;
const companyProposalHistoryRow = (doc: Doc, revision: number): ReviewHistory =>
  ({
    ...doc.history[0]!,
    revision,
    target: { kind: "proposal", proposalId: "PRIVATE-PROPOSAL-ID" },
    before: { status: "absent" },
    after: {
      id: "PRIVATE-PROPOSAL-ID",
      kind: "company",
      itemId: null,
      revision: 3,
      status: "proposed",
      payload: { kind: "company", value: { displayName: "PRIVATE-PROPOSAL-NAME", senderEmail: "private@example.test", senderDomain: "PRIVATE-DOMAIN" } },
      reason: "PRIVATE-PROPOSAL-REASON",
    },
  }) as ReviewHistory;

type Call = { method: string; url: URL; body: string | undefined };
/** Answers the review endpoint from `answer`; everything else the screen asks for (the actions panel) is refused. */
function serve(answer: (call: Call) => unknown) {
  const calls: Call[] = [];
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://app.test");
    if (!url.pathname.startsWith(`${ENDPOINT}/review`)) return jsonResponse({}, 403);
    const call = { method: init?.method ?? "GET", url, body: init?.body as string | undefined };
    calls.push(call);
    const body = answer(call);
    if (body instanceof Error) throw body;
    return jsonResponse(body);
  }) as never;
  return { calls, writes: () => calls.filter((call) => call.method !== "GET") };
}
/** Replies in order; the last reply repeats. */
const serveInOrder = (...replies: unknown[]) => {
  let next = 0;
  return serve(() => replies[Math.min(next++, replies.length - 1)]);
};

function screenFor(props: Partial<React.ComponentProps<typeof EmailExtractionReview>> = {}) {
  const element = (extra: Partial<React.ComponentProps<typeof EmailExtractionReview>> = {}) => (
    <EmailExtractionReview endpoint={ENDPOINT} active copy={en} canReview canReadCompanies={false} senderText="Customer <buyer@example.test>" {...props} {...extra} />
  );
  const view = render(element());
  return { ...view, withCompanyPermission: (canReadCompanies: boolean) => view.rerender(element({ canReadCompanies })) };
}
const user = userEvent.setup({ delay: null });
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const hasButton = (name: string | RegExp) => screen.queryByRole("button", { name }) !== null;
const saveEnabled = () => {
  const save = screen.queryByRole("button", { name: en.save }) as HTMLButtonElement | null;
  return !!save && !save.disabled;
};
const companyProposalButton = new RegExp(`^${en.createProposal} · ${en.company}$`);
const privateText = () => document.body.textContent + Array.from(document.querySelectorAll("input,textarea")).map((field) => (field as HTMLInputElement).value).join(" ");

beforeAll(() => {
  installBrowserShims();
  Object.defineProperty(globalThis, "crypto", { value: webcrypto, configurable: true });
  // jsdom ships neither SubtleCrypto (sender hash) nor structuredClone (proposal drafts), which browsers do.
  globalThis.structuredClone ??= clone;
  // ...and its URLSearchParams has no `size`, which the read URL builder uses to decide whether to add a query.
  if (!("size" in URLSearchParams.prototype))
    Object.defineProperty(URLSearchParams.prototype, "size", { get(this: URLSearchParams) { return Array.from(this.keys()).length; }, configurable: true });
});
const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

describe("review evidence", () => {
  it.each(["ru", "en", "he"] as const)("%s: shows the exact originals beside the saved values, proposals, source quote and server history, with markup escaped", (locale) => {
    const copy = dict[locale].pages.inbox.extraction.review;
    const { container } = render(<ReviewEvidence data={review()} copy={copy} canReadCompanies={false} />);
    const shown = container.textContent!;

    for (const text of [
      copy.original, copy.reviewed, copy.quality, copy.history, copy.proposals, copy.unresolved, copy.qualityNote,
      "99999999999999.1234", "999999999999.123456", "3.0000", "Exact quote אבЖ😀", "server-actor", "2026-10-11T12:00:00.000Z", PROPOSAL,
      "0.75 (3/4)", "0.3333333333333333 (1/3)", "<script>אבЖ😀</script>",
    ])
      expect(shown).toContain(text);
    expect(container.querySelector("script")).toBeNull();
  });

  it("shows an unknown rate as unknown with the real denominator, never NaN", () => {
    const doc = review();
    Object.assign(doc.quality, { reviewed: 0, confirmed: 0, corrected: 0, rejected: 0, accepted: 0, correctionRate: null, unchangedConfirmationRate: null, rejectionRate: null, acceptedMentionRate: null });

    const { container } = render(<ReviewEvidence data={doc} copy={en} canReadCompanies={false} />);

    expect(container.textContent).toContain("Unknown (0/0)");
    expect(container.textContent).not.toContain("NaN");
  });

  it("without the companies permission shows no counterparty, company proposal, company history or counterparty count", () => {
    const doc = withCompany(review(), "PRIVATE-NAME", 7);
    doc.proposals.push({ id: "PRIVATE-PROPOSAL", kind: "company", itemId: null, revision: 2, status: "proposed", payload: { kind: "company", value: { displayName: "PRIVATE-COMPANY", senderEmail: "PRIVATE-EMAIL", senderDomain: "PRIVATE-DOMAIN" } } });
    doc.history.push(companyHistoryRow(doc, 2, "PRIVATE-NAME"));
    doc.quality.counterpartyInterventions = 777;

    const { container } = render(<ReviewEvidence data={doc} copy={en} canReadCompanies={false} />);

    expect(container.textContent).not.toContain("PRIVATE-");
    expect(container.textContent).not.toContain("777");
    expect(container.textContent).toContain(en.withheld);
  });
});

describe("review screen", () => {
  it("lets a manual reviewer correct items and edit proposals, without AI or counterparty controls, and only reads", async () => {
    const server = serveInOrder(review());
    screenFor();

    expect(await screen.findByRole("button", { name: en.edit })).toBeTruthy();
    expect(hasButton(en.editProposal)).toBe(true);
    expect(hasButton(/Message counterparty/)).toBe(false);
    expect(hasButton(/Detect items/)).toBe(false);
    expect(server.writes()).toHaveLength(0);
  });

  it("gives a read-only actor the evidence and paging controls but no way to write", async () => {
    serveInOrder(review());
    screenFor({ canReview: false });

    expect(await screen.findByRole("button", { name: en.reload })).toBeTruthy();
    expect(hasButton(en.edit)).toBe(false);
    expect(hasButton(en.createProposal)).toBe(false);
    expect(screen.getByText(en.readOnly)).toBeTruthy();
  });

  it("names the generation selector with its translated label", async () => {
    serveInOrder(review());
    screenFor();

    expect(await screen.findByRole("combobox", { name: en.generation })).toBeTruthy();
  });
});

describe("company data on screen follows the latest projection, not the page's company permission", () => {
  async function waitForSenderHash() {
    await waitFor(() => expect((button(companyProposalButton) as HTMLButtonElement).disabled).toBe(false));
  }
  async function draftCompany(name = "PRIVATE-NAME") {
    await waitForSenderHash();
    await user.click(button(companyProposalButton));
    await user.type(screen.getByLabelText(en.displayName), name);
    await user.type(screen.getByLabelText(en.reason), "PRIVATE-REASON");
  }

  it.each([
    { page: "history", change: "withheld" },
    { page: "generations", change: "withheld" },
    { page: "history", change: "newer_generation" },
    { page: "generations", change: "newer_generation" },
  ])("a later $change answer while paging $page hides company data and the write controls", async ({ page, change }) => {
    const allowed = withCompany(review(), "PRIVATE-CURRENT-COMPANY", 23);
    allowed.revision = 24;
    allowed.history = [{ ...allowed.history[0]!, revision: 24 }, companyHistoryRow(allowed, 23, "PRIVATE-CURRENT-COMPANY")];
    allowed.nextHistoryCursor = page === "history" ? 21 : null;
    allowed.nextGenerationCursor = page === "generations" ? 4 : null;
    const firstPage = clone(allowed);
    firstPage.history = [];
    firstPage.nextHistoryCursor = page === "history" ? 19 : 24;
    firstPage.nextGenerationCursor = null;
    const latest = clone(allowed);
    latest.history = [];
    latest.nextHistoryCursor = null;
    latest.nextGenerationCursor = null;
    if (change === "withheld") latest.state.counterparty = { status: "withheld" };
    else Object.assign(latest, { revision: 25, currentGeneration: 5, historical: true });
    const server = serveInOrder(allowed, firstPage, latest);
    screenFor({ canReadCompanies: true });
    if (change === "withheld") await draftCompany();
    else await user.click(await screen.findByRole("button", { name: en.edit }));

    await user.click(button(page === "history" ? en.olderHistory : en.olderGenerations));

    if (change === "withheld") {
      await waitFor(() => expect(screen.getByText(en.withheld)).toBeTruthy());
      expect(privateText()).not.toContain("PRIVATE-");
      expect(hasButton(companyProposalButton)).toBe(false);
      expect(hasButton(en.save)).toBe(false);
    } else {
      await waitFor(() => expect(screen.getAllByText(en.historical).length).toBeGreaterThan(0));
      expect(hasButton(en.edit)).toBe(false);
    }
    expect(saveEnabled()).toBe(false);
    expect(server.writes()).toHaveLength(0);
    expect(server.calls).toHaveLength(3);
    expect(server.calls[1]!.url.searchParams.get(page === "history" ? "beforeRevision" : "beforeGeneration")).toBe(page === "history" ? "21" : "4");
  });

  it.each([
    { page: "history", later: "withheld" },
    { page: "generations", later: "withheld" },
    { page: "history", later: "company_visible" },
    { page: "generations", later: "company_visible" },
  ])("retained company history rows that a fresh $later $page page cannot verify are not shown", async ({ page, later }) => {
    const retained = withCompany(review(), "Visible company A", 4);
    retained.revision = 4;
    retained.history.push(companyHistoryRow(retained, 2, "PRIVATE-COMPANY-NAME"), companyProposalHistoryRow(retained, 3));
    retained.nextHistoryCursor = page === "history" ? 2 : null;
    retained.nextGenerationCursor = page === "generations" ? 4 : null;
    const fresh = review();
    fresh.revision = 4;
    if (later === "company_visible") fresh.state.counterparty = retained.state.counterparty;
    const server = serveInOrder(retained, fresh);
    screenFor({ canReadCompanies: true });

    await user.click(await screen.findByRole("button", { name: page === "history" ? en.olderHistory : en.olderGenerations }));

    await waitFor(() => expect(screen.getByText(later === "company_visible" ? "Visible company A" : en.withheld)).toBeTruthy());
    expect(privateText()).not.toMatch(/PRIVATE-|private@example\.test/);
    expect(document.body.textContent).toContain("server-actor");
    expect(document.body.textContent).toContain("Corrected from quote");
    expect(document.body.textContent).toContain("Proposed <tool>");
    expect(server.writes()).toHaveLength(0);
  });

  describe.each([
    { uncertain: false, loss: "permission" },
    { uncertain: false, loss: "projection" },
    { uncertain: true, loss: "permission" },
    { uncertain: true, loss: "projection" },
  ] as const)("a company draft after the operator loses company access (uncertain write: $uncertain, loss through $loss)", ({ uncertain, loss }) => {
    it("hides the draft and its text, offers no resend, and keeps the operation id", async () => {
      const allowed = withCompany(review(), "Visible company A", 1);
      allowed.state.counterparty = { revision: 1, choice: { kind: "unresolved" }, reason: null };
      let projected: Doc = allowed;
      const server = serve(({ method, url }) => {
        if (method === "POST") return new Error("lost acknowledgement");
        const operationId = url.searchParams.get("operationId");
        return { ...projected, operation: operationId ? { operationId, status: "not_observed" } : null };
      });
      const view = screenFor({ canReadCompanies: true });
      await screen.findByRole("button", { name: en.edit });
      await draftCompany();
      if (uncertain) {
        await user.click(button(en.save));
        await screen.findByText(en.uncertain);
        expect(hasButton(en.retryExact)).toBe(true);
      }
      const operationId = server.writes()[0] ? (JSON.parse(server.writes()[0]!.body!) as { operationId: string }).operationId : null;

      if (loss === "permission") view.withCompanyPermission(false);
      else {
        projected = review();
        await user.click(button(uncertain ? en.recover : en.reload));
      }

      await waitFor(() => expect(saveEnabled()).toBe(false));
      expect(privateText()).not.toContain("PRIVATE-");
      expect(screen.queryByDisplayValue(/PRIVATE-/)).toBeNull();
      expect(hasButton(en.retryExact)).toBe(false);
      expect(hasButton(companyProposalButton)).toBe(false);
      if (uncertain) {
        expect(document.body.textContent).toContain(operationId);
        expect(hasButton(en.recover)).toBe(true);
        expect(server.writes()).toHaveLength(1);
      }
    });
  });
});
