import { createHash, webcrypto } from "node:crypto";
import { parseReviewCommand } from "../../../../../../api/src/inbox/extraction/inbox-extraction-review-contract";
import {
  ReviewSession,
  hashSender,
  hasReview,
  makeReviewCommand,
  validateDraft,
  validDecimal,
  type CounterpartyChoice,
  type ProductChoice,
  type ReviewDocument,
  type ReviewDraft,
  type ReviewFacts,
  type ReviewHistory,
  type ReviewResponse,
} from "./email-extraction-review-model";

// The API contract parser is the other end of every command; importing it keeps
// "the browser sends what the server accepts" a checked rule, not a copied shape.

type Doc = ReviewResponse & ReviewDocument;
const ITEM = "11111111-1111-1111-1111-111111111111";
const PRODUCT = "22222222-2222-2222-2222-222222222222";
const PROPOSAL = "33333333-3333-3333-3333-333333333333";
const SENDER_HASH = "b".repeat(64);
const op = (n: number) =>
  `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, "0")}`;
const facts: ReviewFacts = {
  sku: "AB-12",
  mpn: null,
  brand: null,
  description: "End mill",
  quantity: "99999999999999.1234",
  unit: "pcs",
  unitPrice: "999999999999.123456",
  currencyCode: "USD",
};

/** One extracted item, nothing saved yet. The saved item revision trails the document revision. */
function review(revision = 0, generation = 4): Doc {
  return {
    schemaVersion: 1,
    status: "saved",
    reviewId: "r",
    jobId: "j",
    generation,
    revision,
    currentGeneration: 4,
    sourceHash: "a".repeat(64),
    originalSourceHash: "a".repeat(64),
    sourceSchemaVersion: 2,
    historical: generation !== 4,
    eligibility: {
      canReview: generation === 4,
      sourceFresh: true,
      reason: null,
      provenance: "known",
    },
    original: {
      items: [
        { ...facts, id: ITEM, matchStatus: "ambiguous", matchedProduct: null },
      ],
      matching: {
        policy: null,
        staleness: { status: "current", reasons: [] },
        sender: {
          status: "not_evaluated",
          reason: "companies_permission_required",
        },
      },
    },
    state: {
      items: [
        {
          itemId: ITEM,
          revision: revision ? revision - 1 : 0,
          disposition: "unreviewed",
          facts: { ...facts },
          productChoice: { kind: "unresolved" },
          reason: null,
        },
      ],
      counterparty: { status: "withheld" },
    },
    proposals: [],
    history: [],
    nextHistoryCursor: null,
    generations: [generationRow(generation, revision)],
    nextGenerationCursor: null,
    operation: null,
  } as unknown as Doc;
}
const generationRow = (generation: number, revision = 4) => ({
  generation,
  revision,
  completedAt: null,
  sourceSchemaVersion: 2,
  historical: generation !== 4,
});
const productRow = (revision: number) =>
  ({
    revision,
    operationId: op(revision),
    target: { kind: "item", itemId: ITEM },
    before: { revision: 0 },
    after: { revision },
  }) as unknown as ReviewHistory;
const companyRow = (revision: number, name: string) =>
  ({
    ...productRow(revision),
    target: { kind: "counterparty" },
    after: {
      revision,
      choice: { kind: "company", companyId: PRODUCT, contactId: null, selection: "manual", company: { id: PRODUCT, displayName: name } },
      reason: "Saved company reason",
    },
  }) as unknown as ReviewHistory;
const companyProposalRow = (revision: number, name: string) =>
  ({
    ...productRow(revision),
    target: { kind: "proposal", proposalId: PROPOSAL },
    before: { status: "absent" },
    after: { ...companyProposal(name), revision },
  }) as unknown as ReviewHistory;
const companyProposal = (name: string) => ({
  id: PROPOSAL,
  kind: "company" as const,
  itemId: null,
  revision: 22,
  status: "proposed" as const,
  payload: companyPayload(name),
  reason: "PRIVATE-PROPOSAL-REASON",
});
const companyPayload = (name: string) => ({
  kind: "company" as const,
  value: { displayName: name, senderEmail: "private@example.test", senderDomain: null },
});
const unresolved = { kind: "unresolved" } as const;
function withCompanyState(doc: Doc, name = "Visible company A"): Doc {
  doc.state.counterparty = {
    revision: doc.revision,
    choice: { kind: "company", companyId: PRODUCT, contactId: null, selection: "manual", company: { id: PRODUCT, displayName: name } },
    reason: null,
  } as Doc["state"]["counterparty"];
  return doc;
}
const withUniqueSender = (doc: Doc, contactId: string | null = null): Doc => {
  doc.original.matching.sender = {
    status: "matched",
    reason: null,
    candidates: [{ companyId: PRODUCT, companyDisplayName: "Visible company", contactId, contactName: null }],
  };
  return doc;
};
const withMatchedProduct = (doc: Doc): Doc => {
  doc.original.items[0]!.matchStatus = "matched";
  doc.original.items[0]!.matchedProduct = { id: PROPOSAL, defaultName: "Original" };
  return doc;
};

function itemDraft(patch: Partial<Extract<ReviewDraft, { kind: "item" }>> = {}): ReviewDraft {
  return {
    kind: "item",
    itemId: ITEM,
    action: "accept",
    facts: { ...facts, quantity: "3.0000" },
    productChoice: { kind: "catalog", productId: PRODUCT, selection: "suggestion" },
    reason: "",
    ...patch,
  };
}
const companyProposalDraft = (name = "PRIVATE-DRAFT", reason = "PRIVATE-DRAFT-REASON"): ReviewDraft => ({
  kind: "proposal",
  action: "create",
  itemId: null,
  payload: companyPayload(name),
  reason,
});
const productProposalDraft = (value: Partial<{ name: string }> = {}): ReviewDraft => ({
  kind: "proposal",
  action: "create",
  itemId: ITEM,
  payload: { kind: "product", value: { name: "Proposed end mill", sku: null, mpn: null, brand: null, description: null, unit: null, ...value } },
  reason: "",
});

const omit = (value: object, keys: string[]) => Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)));
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

/** A session wired to a scripted server: queue replies in the order the session will ask. */
function scenario() {
  const fetcher = jest.fn<Promise<Response>, [string, RequestInit]>();
  let id = 0;
  const session = new ReviewSession("/api/proxy/review", () => {}, fetcher as unknown as typeof fetch, () => op(++id));
  const reply = (body: unknown, status = 200) => void fetcher.mockResolvedValueOnce(json(body, status));
  const lose = (message = "lost") => void fetcher.mockRejectedValueOnce(new Error(message));
  const posts = () => fetcher.mock.calls.filter(([, init]) => init.method === "POST");
  const reads = () => fetcher.mock.calls.filter(([, init]) => init.method === "GET");
  const param = (call: [string, RequestInit], name: string) => new URL(call[0], "https://x.test").searchParams.get(name);
  async function open(doc: Doc = review(), draft: ReviewDraft | null = itemDraft()) {
    reply(doc);
    await session.load();
    if (draft) session.edit(draft);
  }
  /** The write is lost in transit; the follow-up read by operation id says the server never saw it. */
  async function saveLostInTransit(options: { doc?: Doc; senderHash?: string } = {}) {
    const recovery = structuredClone(options.doc ?? (session.state.data as Doc));
    recovery.operation = { operationId: op(id + 1), status: "not_observed" };
    lose("lost acknowledgement");
    reply(recovery);
    await session.save(options.senderHash);
  }
  return { session, fetcher, reply, lose, posts, reads, param, open, saveLostInTransit };
}

describe("commands sent to the server", () => {
  it("pin the revisions the operator saw and keep fact text exact", () => {
    const data = review(7);
    const draft = itemDraft({ facts: { ...facts, sku: "", mpn: null, quantity: facts.quantity } });
    const command = makeReviewCommand(data, draft, op(1));

    expect(command).toEqual({
      operationId: op(1),
      expectedGeneration: 4,
      expectedSourceHash: "a".repeat(64),
      expectedRevision: 7,
      command: "item",
      itemId: ITEM,
      expectedItemRevision: 6,
      action: "accept",
      facts: { ...facts, sku: "", mpn: null },
      productChoice: { kind: "catalog", productId: PRODUCT, selection: "suggestion" },
    });
    expect(JSON.stringify(command)).toContain("999999999999.123456");
  });

  it.each([
    ["catalog suggestion", { kind: "catalog", productId: PRODUCT, selection: "suggestion", product: { id: PRODUCT, defaultName: "Visible product" } }],
    ["catalog manual", { kind: "catalog", productId: PRODUCT, selection: "manual", product: { id: PRODUCT, defaultName: "Visible product" } }],
    ["proposal", { kind: "proposal", proposalId: PROPOSAL, display: "Read-only metadata" }],
    ["unresolved", { kind: "unresolved", display: "Read-only metadata" }],
  ])("send only the choice, never read-only projection fields (product: %s)", (_name, projected) => {
    const command = makeReviewCommand(review(3), itemDraft({ productChoice: projected as ProductChoice }), op(1));
    const choice = omit(projected, ["product", "display"]);

    expect(() => parseReviewCommand(command)).not.toThrow();
    expect(command).toHaveProperty("productChoice", choice);
  });

  it.each([
    ["company without contact", { kind: "company", companyId: PRODUCT, contactId: null, selection: "manual", company: { id: PRODUCT, displayName: "Visible company" } }],
    ["company with contact", { kind: "company", companyId: PRODUCT, contactId: PROPOSAL, selection: "manual", contact: { id: PROPOSAL, fullName: "Visible contact" } }],
    ["proposal", { kind: "proposal", proposalId: PROPOSAL, display: "Read-only metadata" }],
    ["unresolved", { kind: "unresolved", display: "Read-only metadata" }],
  ])("send only the choice, never read-only projection fields (counterparty: %s)", (_name, projected) => {
    const data = review(3);
    data.state.counterparty = { revision: 2, choice: projected as CounterpartyChoice, reason: "Previous decision" } as Doc["state"]["counterparty"];
    const command = makeReviewCommand(data, { kind: "counterparty", choice: projected as CounterpartyChoice, reason: "Checked sender again" }, op(1), SENDER_HASH);
    const choice = omit(projected, ["company", "contact", "display"]);

    expect(() => parseReviewCommand(command)).not.toThrow();
    expect(command).toMatchObject({ command: "counterparty", choice, expectedCounterpartyRevision: 2, expectedSenderHash: SENDER_HASH, reason: "Checked sender again" });
    expect(command).not.toHaveProperty("facts");
  });

  it("trim reasons and leave a blank reason out", () => {
    expect(makeReviewCommand(review(), itemDraft({ reason: "  Wrong size  " }), op(1))).toHaveProperty("reason", "Wrong size");
    expect(makeReviewCommand(review(), itemDraft({ reason: "   " }), op(1))).not.toHaveProperty("reason");
    expect(makeReviewCommand(review(), itemDraft({ action: "reject", reason: "  Duplicate line " }), op(1))).toMatchObject({ action: "reject", reason: "Duplicate line" });
  });

  it("create, edit and withdraw a proposal against the current target and proposal revisions", () => {
    const data = review(5);
    const create = productProposalDraft();
    data.proposals = [{ id: PROPOSAL, itemId: ITEM, kind: "product", revision: 7, status: "proposed", payload: (create as unknown as { payload: Doc["proposals"][number]["payload"] }).payload }];

    expect(makeReviewCommand(data, create, op(1))).toMatchObject({ command: "proposal", action: "create", expectedTargetRevision: 4, itemId: ITEM });
    expect(makeReviewCommand(data, { ...create, action: "edit", proposalId: PROPOSAL } as ReviewDraft, op(1))).toMatchObject({ action: "edit", proposalId: PROPOSAL, expectedProposalRevision: 7, expectedTargetRevision: 4 });
    expect(makeReviewCommand(data, { ...create, action: "withdraw", proposalId: PROPOSAL, reason: "Duplicate" } as ReviewDraft, op(1))).toMatchObject({ action: "withdraw", proposalId: PROPOSAL, expectedProposalRevision: 7, reason: "Duplicate" });
  });

  it("bind company commands to the sender hash and refuse to build them without it or when companies are withheld", () => {
    const visible = withCompanyState(review(3));
    const company = companyProposalDraft("New company", "");
    const counterparty: ReviewDraft = { kind: "counterparty", choice: unresolved, reason: "Sender belongs elsewhere" };

    expect(makeReviewCommand(visible, company, op(1), SENDER_HASH)).toMatchObject({ command: "proposal", itemId: null, expectedSenderHash: SENDER_HASH, expectedTargetRevision: 3 });
    expect(makeReviewCommand(visible, productProposalDraft(), op(1))).not.toHaveProperty("expectedSenderHash");
    expect(() => makeReviewCommand(visible, company, op(1))).toThrow("invalid");
    expect(() => makeReviewCommand(visible, counterparty, op(1))).toThrow("invalid");
    expect(() => makeReviewCommand(review(3), counterparty, op(1), SENDER_HASH)).toThrow("invalid");
  });

  it.each([undefined, null, "", " Customer <אבג+Ж😀@example.test> "])("hash the exact UTF-8 sender text with SHA-256 (%p)", async (sender) => {
    const previous = global.crypto;
    Object.defineProperty(global, "crypto", { value: webcrypto, configurable: true });
    try {
      expect(await hashSender(sender)).toBe(createHash("sha256").update(sender ?? "").digest("hex"));
    } finally {
      Object.defineProperty(global, "crypto", { value: previous, configurable: true });
    }
  });
});

describe("draft validation", () => {
  it.each(["0", "0.5", "99999999999999.1234"])("accepts the quantity %s", (value) => {
    expect(validDecimal(value, 4)).toBe(true);
  });
  it("accepts a missing quantity", () => expect(validDecimal(null, 4)).toBe(true));
  it.each(["1e3", "-1", "01", "1,25", "1.", "1.12345", "100000000000000", ""])("rejects the quantity %p", (value) => {
    expect(validDecimal(value, 4)).toBe(false);
  });

  const longText = (length: number) => "x".repeat(length);
  it.each([
    ["sku of 160 characters", itemDraft({ facts: { ...facts, sku: longText(160) } }), true],
    ["sku of 161 characters", itemDraft({ facts: { ...facts, sku: longText(161) } }), false],
    ["unit price with 7 decimals", itemDraft({ facts: { ...facts, unitPrice: "1.1234567" } }), false],
    ["upper-case currency", itemDraft({ facts: { ...facts, currencyCode: "EUR" } }), true],
    ["lower-case currency", itemDraft({ facts: { ...facts, currencyCode: "eur" } }), false],
    ["two-letter currency", itemDraft({ facts: { ...facts, currencyCode: "EU" } }), false],
    ["no currency", itemDraft({ facts: { ...facts, currencyCode: null } }), true],
    ["reason of 1000 characters", itemDraft({ reason: longText(1000) }), true],
    ["reason of 1001 characters", itemDraft({ reason: longText(1001) }), false],
    ["unknown item", itemDraft({ itemId: PROPOSAL }), false],
    ["product id that is not a UUID", itemDraft({ productChoice: { kind: "catalog", productId: "nope", selection: "manual" } }), false],
    ["proposal id that is not a UUID", itemDraft({ productChoice: { kind: "proposal", proposalId: "nope" } }), false],
  ])("item decision: %s", (_name, draft, valid) => {
    expect(validateDraft(draft, review())).toBe(valid);
  });

  it("requires a reason to reject, reopen or override the matched product, but not for a facts-only correction", () => {
    const matched = withMatchedProduct(review());

    for (const action of ["reject", "reopen"] as const) {
      expect(validateDraft(itemDraft({ action }), review())).toBe(false);
      expect(validateDraft(itemDraft({ action, reason: "Wrong line" }), review())).toBe(true);
    }
    expect(validateDraft(itemDraft(), review())).toBe(true);
    expect(validateDraft(itemDraft(), matched)).toBe(false);
    expect(validateDraft(itemDraft({ reason: "Wrong size" }), matched)).toBe(true);
    expect(validateDraft(itemDraft({ productChoice: { kind: "catalog", productId: PROPOSAL, selection: "manual" } }), matched)).toBe(true);
  });

  it("requires a reason to move away from the one matched sender company, or to propose another company", () => {
    const sender = withUniqueSender(review());
    const keep: ReviewDraft = { kind: "counterparty", choice: { kind: "company", companyId: PRODUCT, contactId: null, selection: "suggestion" }, reason: "" };
    const move: ReviewDraft = { kind: "counterparty", choice: unresolved, reason: "" };

    expect(validateDraft(keep, sender)).toBe(true);
    expect(validateDraft(move, sender)).toBe(false);
    expect(validateDraft({ ...move, reason: "Sender belongs elsewhere" }, sender)).toBe(true);
    expect(validateDraft(move, review())).toBe(true);
    expect(validateDraft(companyProposalDraft("New company", ""), sender)).toBe(false);
    expect(validateDraft(companyProposalDraft("New company", "Different company"), sender)).toBe(true);
    expect(validateDraft(companyProposalDraft("New company", ""), review())).toBe(true);
  });

  it("requires a reason to propose a product for an item that already has a matched product", () => {
    expect(validateDraft(productProposalDraft(), review())).toBe(true);
    expect(validateDraft(productProposalDraft(), withMatchedProduct(review()))).toBe(false);
    expect(validateDraft({ ...productProposalDraft(), reason: "Wrong match" } as ReviewDraft, withMatchedProduct(review()))).toBe(true);
  });

  it("requires a reason and a proposal id to withdraw a proposal", () => {
    const withdraw = { ...productProposalDraft(), action: "withdraw", proposalId: PROPOSAL } as ReviewDraft;

    expect(validateDraft(withdraw, review())).toBe(false);
    expect(validateDraft({ ...withdraw, reason: "Duplicate" } as ReviewDraft, review())).toBe(true);
    expect(validateDraft({ ...withdraw, reason: "Duplicate", proposalId: undefined } as ReviewDraft, review())).toBe(false);
  });

  it.each([
    ["blank name", productProposalDraft({ name: "  " }), false],
    ["name of 500 characters", productProposalDraft({ name: longText(500) }), true],
    ["name of 501 characters", productProposalDraft({ name: longText(501) }), false],
    ["company sender e-mail without a domain dot", { ...companyProposalDraft("Acme", "r"), payload: companyPayloadWith({ senderEmail: "buyer@acme" }) } as ReviewDraft, false],
    ["company sender e-mail with spaces", { ...companyProposalDraft("Acme", "r"), payload: companyPayloadWith({ senderEmail: "buyer @acme.test" }) } as ReviewDraft, false],
    ["company sender e-mail well formed", { ...companyProposalDraft("Acme", "r"), payload: companyPayloadWith({ senderEmail: "buyer@acme.test" }) } as ReviewDraft, true],
    ["company sender domain of 253 characters", { ...companyProposalDraft("Acme", "r"), payload: companyPayloadWith({ senderDomain: longText(253) }) } as ReviewDraft, true],
    ["company sender domain of 254 characters", { ...companyProposalDraft("Acme", "r"), payload: companyPayloadWith({ senderDomain: longText(254) }) } as ReviewDraft, false],
  ])("proposal: %s", (_name, draft, valid) => {
    expect(validateDraft(draft, review())).toBe(valid);
  });
});
function companyPayloadWith(value: Partial<{ senderEmail: string | null; senderDomain: string | null }>) {
  return { kind: "company" as const, value: { displayName: "Acme", senderEmail: null, senderDomain: null, ...value } };
}

describe("saving", () => {
  it("sends one write however often the button is pressed, then shows the saved state and keeps the original extraction", async () => {
    const { session, fetcher, open } = scenario();
    await open();
    let finish!: (value: Response) => void;
    fetcher.mockImplementationOnce(() => new Promise<Response>((resolve) => (finish = resolve)));

    const first = session.save();
    await session.save();
    expect(fetcher).toHaveBeenCalledTimes(2);

    const saved = review(1);
    saved.state.items[0]!.facts.quantity = "3.0000";
    finish(json(saved));
    await first;

    expect(session.state.draft).toBeNull();
    expect(session.state.saved).toBe(true);
    expect(session.state.data?.original?.items[0]?.quantity).toBe(facts.quantity);
    expect(session.state.data?.state?.items[0]?.facts.quantity).toBe("3.0000");
  });

  it("ignores a refresh while its own write is in flight and then shows the write's result", async () => {
    const { session, fetcher, open } = scenario();
    await open();
    let finish!: (value: Response) => void;
    fetcher.mockImplementationOnce(() => new Promise<Response>((resolve) => (finish = resolve)));
    const save = session.save();

    await session.load();
    expect(fetcher).toHaveBeenCalledTimes(2);

    finish(json(review(1)));
    await save;
    expect(session.state.saved).toBe(true);
    expect(session.state.data?.revision).toBe(1);
  });

  it.each([
    ["the review is read-only", (doc: Doc) => (doc.eligibility.canReview = false)],
    ["the saved document is marked historical", (doc: Doc) => (doc.historical = true)],
    ["an older generation is selected", (doc: Doc) => Object.assign(doc, { generation: 3, currentGeneration: 4 })],
  ])("never writes when %s", async (_name, change) => {
    const { session, open, posts } = scenario();
    const doc = review();
    change(doc);

    await open(doc);
    await session.save();

    expect(posts()).toHaveLength(0);
  });

  it("ignores a replacement draft while a write is pending", async () => {
    const { session, open, lose, posts } = scenario();
    await open();
    lose();
    lose("read failed");
    await session.save();
    expect(session.state.pending).not.toBeNull();

    session.edit(itemDraft({ reason: "replacement" }));

    expect(session.state.draft).toEqual(itemDraft());
    expect(posts()).toHaveLength(1);
  });

  it("ignores a replacement draft while a conflict is open, but lets the operator discard the draft", async () => {
    const { session, open, reply } = scenario();
    await open();
    reply(review(2));
    await session.load();
    expect(session.state.conflict).toBe("revision");

    session.edit(itemDraft({ reason: "replacement" }));
    expect(session.state.draft).toEqual(itemDraft());

    session.edit(null);
    expect(session.state.draft).toBeNull();
    expect(session.state.conflict).toBeNull();
  });

  it("shows a revision conflict, keeps the draft and writes again only after an explicit reapply with a new operation id", async () => {
    const { session, fetcher, open, reply, posts } = scenario();
    await open();
    reply({ code: "EMAIL_REVIEW_REVISION_CHANGED" }, 409);
    reply(review(2));
    await session.save();
    const first = JSON.parse(posts()[0]![1].body as string);

    expect(session.state.conflict).toBe("revision");
    expect(session.state.draft).toEqual(itemDraft());
    expect(session.state.data?.revision).toBe(2);

    await session.save();
    expect(fetcher).toHaveBeenCalledTimes(3);

    reply(review(3));
    await session.save(undefined, true);
    const second = JSON.parse(posts()[1]![1].body as string);
    expect(second.operationId).not.toBe(first.operationId);
    expect(second).toMatchObject({ expectedRevision: 2, facts: first.facts });
  });

  it("will not reapply over a revision conflict until the comparison read has succeeded", async () => {
    const { session, fetcher, open, reply, lose, posts } = scenario();
    await open();
    reply({ code: "EMAIL_REVIEW_REVISION_CHANGED" }, 409);
    lose("offline");
    await session.save();
    await session.save(undefined, true);
    expect(posts()).toHaveLength(1);
    expect(fetcher).toHaveBeenCalledTimes(3);

    reply(review(2));
    await session.load();

    expect(session.state.error).toBeNull();
    expect(session.state.draft).toEqual(itemDraft());
    expect(session.state.conflict).toBe("revision");
  });

  it("finds a changed revision on refresh without merging the draft", async () => {
    const { session, open, reply, posts } = scenario();
    await open();
    reply(review(2));
    await session.load();

    await session.save();

    expect(session.state.conflict).toBe("revision");
    expect(session.state.draft).toEqual(itemDraft());
    expect(posts()).toHaveLength(0);
  });

  it("keeps a draft made on an old source blocked even after the source reads as unchanged again", async () => {
    const { session, open, reply, posts } = scenario();
    await open();
    const changed = review(1);
    changed.sourceHash = "c".repeat(64);
    reply(changed);
    await session.load();
    expect(session.state.conflict).toBe("source");

    reply(review(0));
    await session.load();
    await session.save(undefined, true);

    expect(session.state.conflict).toBe("source");
    expect(posts()).toHaveLength(0);
  });

  it.each(["generation", "source"] as const)("treats a changed %s as a source conflict that stays dominant over later revision refreshes", async (change) => {
    const { session, fetcher, open, reply, posts } = scenario();
    await open();
    const changed = review(1, change === "generation" ? 5 : 4);
    changed.currentGeneration = changed.generation;
    changed.historical = false;
    changed.eligibility.canReview = true;
    if (change === "source") changed.sourceHash = "c".repeat(64);
    reply(changed);
    await session.load();
    expect(session.state.conflict).toBe("source");

    reply({ ...changed, revision: 2 });
    await session.load();
    await session.save(undefined, true);
    expect(posts()).toHaveLength(0);
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(session.state.conflict).toBe("source");
    expect(session.state.draft).toEqual(itemDraft());

    // Discarding and drafting again binds the new draft to the changed source.
    session.edit(null);
    session.edit(itemDraft());
    reply({ ...changed, revision: 3 });
    await session.save();
    expect(JSON.parse(posts()[0]![1].body as string)).toMatchObject({ expectedGeneration: changed.generation, expectedSourceHash: changed.sourceHash });
  });

  it("keeps a draft in conflict and never rebases it silently after the server says the source changed", async () => {
    const { session, open, reply, posts } = scenario();
    await open();
    const next = review(0, 5);
    next.currentGeneration = 5;
    next.historical = false;
    next.eligibility.canReview = true;
    reply({ code: "EMAIL_REVIEW_SOURCE_CHANGED" }, 409);
    reply(next);
    await session.save();
    expect(session.state.conflict).toBe("source");

    await session.save(undefined, true);

    expect(posts()).toHaveLength(1);
    expect(session.state.draft).toEqual(itemDraft());
  });

  it("marks a draft as a source conflict when the reloaded source is no longer fresh", async () => {
    const { session, open, reply, posts } = scenario();
    await open();
    const stale = review(0);
    stale.eligibility.sourceFresh = false;
    reply(stale);
    await session.load();
    expect(session.state.conflict).toBe("source");

    await session.save();

    expect(posts()).toHaveLength(0);
  });

  it("marks a draft as a source conflict when the document read turns historical for the same generation", async () => {
    const { session, open, reply, posts } = scenario();
    await open();
    const historical = review(0);
    historical.historical = true;
    reply(historical);
    await session.load();

    expect(session.state.conflict).toBe("source");
    await session.save();
    expect(posts()).toHaveLength(0);
  });

  it("reports a missing-reason answer as an invalid draft and any other refusal as a failed save, clearing the operation either way", async () => {
    const { session, open, reply, posts } = scenario();
    await open();

    reply({ code: "EMAIL_REVIEW_REASON_REQUIRED" }, 409);
    await session.save();
    expect(session.state.error).toBe("invalid");
    expect(session.state.pending).toBeNull();

    reply({ code: "EMAIL_REVIEW_SOMETHING_ELSE" }, 409);
    await session.save();
    expect(session.state.error).toBe("save");
    expect(session.state.pending).toBeNull();

    reply({}, 403);
    await session.save();
    expect(session.state.error).toBe("save");
    expect(session.state.pending).toBeNull();
    expect(posts()).toHaveLength(3);
  });

  it("reports an invalid draft without contacting the server", async () => {
    const { session, open, posts } = scenario();
    await open(review(), itemDraft({ facts: { ...facts, quantity: "1e3" } }));

    await session.save();

    expect(session.state.error).toBe("invalid");
    expect(posts()).toHaveLength(0);
  });
});

describe("lost acknowledgements", () => {
  it.each([
    ["network failure", (s: ReturnType<typeof scenario>) => s.lose()],
    ["server error", (s: ReturnType<typeof scenario>) => s.reply({}, 503)],
    ["unreadable answer", (s: ReturnType<typeof scenario>) => void s.fetcher.mockResolvedValueOnce(new Response("{"))],
  ])("after a %s the session asks by operation id and resends the identical payload only on a deliberate retry", async (_name, failWrite) => {
    const s = scenario();
    await s.open();
    failWrite(s);
    const notObserved = review();
    notObserved.operation = { operationId: op(1), status: "not_observed" };
    s.reply(notObserved);
    await s.session.save();

    expect(s.fetcher.mock.calls.map(([, init]) => init.method)).toEqual(["GET", "POST", "GET"]);
    expect(s.param(s.fetcher.mock.calls[2]!, "operationId")).toBe(op(1));
    expect(s.session.state.recovery?.status).toBe("not_observed");

    s.reply(review(1));
    await s.session.retryExact();
    expect(s.fetcher.mock.calls[3]![1].body).toBe(s.fetcher.mock.calls[1]![1].body);
    expect(s.session.state.pending).toBeNull();
  });

  it("keeps the exact write and the draft when the recovery read also fails, and allows no resend before a successful read", async () => {
    const s = scenario();
    await s.open();
    s.lose();
    s.lose("read failed");
    await s.session.save();
    const exact = s.session.state.pending!.payload;

    expect(s.session.state.error).toBe("load");
    expect(s.session.state.draft).toEqual(itemDraft());

    await s.session.retryExact();
    expect(s.fetcher).toHaveBeenCalledTimes(3);
    expect(s.posts()).toHaveLength(1);

    const data = review();
    data.operation = { operationId: s.session.state.pending!.command.operationId, status: "not_observed" };
    s.reply(data);
    await s.session.load();
    expect(s.session.state.pending?.payload).toBe(exact);
  });

  it("treats a committed receipt as done even when another generation is now selected", async () => {
    const s = scenario();
    await s.open();
    const data = review(0, 5);
    data.operation = { operationId: op(1), status: "committed", generation: 4, historical: true, receipt: productRow(1) };
    s.lose();
    s.reply(data);

    await s.session.save();

    expect(s.session.state.recovery).toMatchObject({ status: "committed", generation: 4, historical: true });
    expect(s.session.state.data?.generation).toBe(5);
    expect(s.session.state.pending).toBeNull();
    expect(s.session.state.draft).toBeNull();
    expect(s.posts()).toHaveLength(1);
  });

  it("ignores a reply that arrives after the panel is closed, and on reopening asks about the original operation", async () => {
    const s = scenario();
    await s.open();
    let finish!: (value: Response) => void;
    s.fetcher.mockImplementationOnce(() => new Promise<Response>((resolve) => (finish = resolve)));
    const save = s.session.save();
    const exact = s.session.state.pending!.payload;

    s.session.suspend();
    finish(json(review(99)));
    await save;
    expect(s.session.state.data?.revision).toBe(0);
    expect(s.session.state.pending?.payload).toBe(exact);

    const committed = review(1);
    committed.operation = { operationId: s.session.state.pending!.command.operationId, status: "committed", generation: 4, historical: false, receipt: productRow(1) };
    s.reply(committed);
    await s.session.activate();

    const reopen = s.fetcher.mock.calls[2]!;
    expect(reopen[1].method).toBe("GET");
    expect(s.param(reopen, "operationId")).toBe(op(1));
    expect(s.session.state.recovery?.status).toBe("committed");
  });

  it("ignores a late revision-conflict body after a newer generation was opened, and never resends the old company draft", async () => {
    const s = scenario();
    await s.open(withCompanyState(review(1)), null);
    const draft = companyProposalDraft("Old source company", "");
    s.session.edit(draft);
    let releaseBody!: (value: unknown) => void;
    let bodyRequested!: () => void;
    const requested = new Promise<void>((resolve) => (bodyRequested = resolve));
    s.fetcher.mockResolvedValueOnce({
      status: 409,
      ok: false,
      json: () => {
        bodyRequested();
        return new Promise((resolve) => (releaseBody = resolve));
      },
    } as unknown as Response);
    const save = s.session.save(SENDER_HASH);
    await requested;
    const pending = s.session.state.pending;

    s.session.suspend();
    const next = withCompanyState(review(1, 5));
    next.currentGeneration = 5;
    next.historical = false;
    next.eligibility.canReview = true;
    next.operation = { operationId: pending!.command.operationId, status: "not_observed" };
    s.reply(next);
    await s.session.activate();
    expect(s.session.state.conflict).toBe("source");

    releaseBody({ code: "EMAIL_REVIEW_REVISION_CHANGED" });
    await save;
    await s.session.save(SENDER_HASH, true);

    expect(s.posts()).toHaveLength(1);
    expect(s.session.state.conflict).toBe("source");
    expect(s.session.state.pending).toBe(pending);
    expect(s.session.state.draft).toEqual(draft);
    expect(s.session.state.data?.generation).toBe(5);
  });
});

describe("history and generation pages", () => {
  it("merge older history and generation pages in order without duplicates and ask for the right cursor", async () => {
    const s = scenario();
    const data = review(5);
    data.history = [productRow(5), productRow(4)];
    data.nextHistoryCursor = 4;
    data.generations = [generationRow(4, 5), generationRow(3)];
    data.nextGenerationCursor = 3;
    s.reply(data);
    await s.session.load();

    const olderHistory = review(5);
    olderHistory.history = [productRow(4), productRow(3)];
    olderHistory.nextHistoryCursor = 3;
    s.reply(olderHistory);
    await s.session.load({ generation: 4, beforeRevision: 4 });
    expect(s.session.state.data?.history?.map((row) => row.revision)).toEqual([5, 4, 3]);

    const olderGenerations = review(5);
    olderGenerations.generations = [generationRow(3), generationRow(2)];
    s.reply(olderGenerations);
    await s.session.load({ generation: 4, beforeGeneration: 3 });

    expect(s.session.state.data?.generations.map((row) => row.generation)).toEqual([4, 3, 2]);
    expect(s.session.state.data?.history?.map((row) => row.revision)).toEqual([5, 4, 3]);
    expect(s.param(s.fetcher.mock.calls[1]!, "beforeRevision")).toBe("4");
    expect(s.param(s.fetcher.mock.calls[2]!, "beforeGeneration")).toBe("3");
  });

  it("keeps retained generations reachable when the current extraction is unavailable", async () => {
    const s = scenario();
    s.reply({
      schemaVersion: 1,
      status: "unavailable",
      currentGeneration: 5,
      eligibility: { canReview: false, reason: "completed_original_required" },
      generations: [generationRow(4, 1)],
      nextGenerationCursor: null,
      operation: null,
    });
    await s.session.load();
    expect(hasReview(s.session.state.data)).toBe(false);
    expect(s.session.state.data?.generations).toHaveLength(1);

    const retained = review(1, 4);
    retained.history = [productRow(1)];
    s.reply(retained);
    await s.session.load({ generation: 4 });

    expect(s.session.state.data?.history).toHaveLength(1);
  });
});

describe("company data that the server later withholds", () => {
  const withheldPages = [{ page: "history" }, { page: "generations" }] as const;

  it.each(withheldPages.flatMap(({ page }) => [false, true].map((uncertain) => ({ page, uncertain }))))(
    "a later withheld $page page removes company rows, proposals, drafts and state but keeps an uncertain write opaque (uncertain=$uncertain)",
    async ({ page, uncertain }) => {
      const s = scenario();
      const allowed = withCompanyState(review(24));
      const privateRow = companyRow(23, "PRIVATE-CURRENT-COMPANY");
      allowed.state.counterparty = privateRow.after as Doc["state"]["counterparty"];
      allowed.history = [productRow(24), privateRow, productRow(21)];
      allowed.nextHistoryCursor = 21;
      allowed.nextGenerationCursor = 3;
      allowed.proposals = [companyProposal("PRIVATE-DRAFT") as Doc["proposals"][number]];
      await s.open(allowed, null);
      s.session.edit(companyProposalDraft());
      if (uncertain) await s.saveLostInTransit({ senderHash: SENDER_HASH });
      const pending = s.session.state.pending;
      const operation = pending ? ({ operationId: pending.command.operationId, status: "not_observed" } as const) : null;

      const firstPage = structuredClone(allowed);
      firstPage.history = page === "history" ? [productRow(19), companyRow(18, "PRIVATE-FIRST-PAGE")] : [];
      firstPage.nextHistoryCursor = page === "history" ? 18 : 24;
      firstPage.generations = [generationRow(3), generationRow(2)];
      firstPage.nextGenerationCursor = 2;
      firstPage.operation = operation;
      const latest = review(24);
      latest.history = [productRow(21)];
      latest.operation = operation;
      s.reply(firstPage);
      s.reply(latest);
      await s.session.load(page === "history" ? { generation: 4, beforeRevision: 21 } : { generation: 4, beforeGeneration: 3 });

      expect(s.session.state.data?.state?.counterparty).toEqual(latest.state.counterparty);
      expect(s.session.state.data?.proposals).toEqual([]);
      expect(JSON.stringify(s.session.state.data)).not.toContain("PRIVATE-");
      expect(s.session.state.draft).toBeNull();
      expect(s.session.state.error).toBe("load");
      expect(s.session.state.data?.history?.map((row) => row.revision)).toEqual(page === "history" ? [24, 21, 19] : [24, 21]);
      expect(s.session.state.data?.nextHistoryCursor).toBe(page === "history" ? 18 : 21);
      expect(s.session.state.data?.nextGenerationCursor).toBe(page === "history" ? 3 : 2);
      expect(s.session.state.pending).toBe(pending);

      await s.session.retryExact();
      await s.session.save(SENDER_HASH, true);
      expect(s.posts()).toHaveLength(uncertain ? 1 : 0);
      if (pending) {
        expect(s.session.state.recovery).toEqual(operation);
        for (const call of s.reads().slice(-2)) expect(s.param(call, "operationId")).toBe(pending.command.operationId);
      }
    },
  );

  it.each(withheldPages.flatMap(({ page }) => ["withheld", "company_now_visible"].map((authority) => ({ page, authority }))))(
    "reconciles retained company history with a $authority $page page and continues paging from the right cursor",
    async ({ page, authority }) => {
      const s = scenario();
      const allowed = withCompanyState(review(24));
      allowed.history = [productRow(24), companyRow(23, "PRIVATE-COMPANY"), companyProposalRow(22, "PRIVATE-PROPOSAL"), productRow(21)];
      allowed.nextHistoryCursor = 21;
      allowed.generations.push(generationRow(3));
      allowed.nextGenerationCursor = 3;
      await s.open(allowed, null);

      const denied = review(24);
      if (authority === "company_now_visible") denied.state.counterparty = allowed.state.counterparty;
      denied.history = page === "history" ? [productRow(19)] : [];
      denied.nextHistoryCursor = page === "history" ? 19 : null;
      denied.generations = [generationRow(3), generationRow(2)];
      denied.nextGenerationCursor = 2;
      s.reply(denied);
      if (page === "history") {
        const revalidated = structuredClone(denied);
        revalidated.history = [productRow(21)];
        revalidated.nextHistoryCursor = null;
        s.reply(revalidated);
      }
      await s.session.load(page === "history" ? { generation: 4, beforeRevision: 21 } : { generation: 4, beforeGeneration: 3 });

      const shown = s.session.state.data!;
      expect(JSON.stringify(shown.history)).not.toMatch(/PRIVATE-|private@example\.test/);
      expect(shown.history?.map((row) => row.revision)).toEqual(page === "history" ? [24, 21, 19] : [24, 21]);
      expect(shown.nextHistoryCursor).toBe(page === "history" ? 19 : 21);
      expect(shown.generations.map((row) => row.generation)).toEqual(page === "history" ? [4, 3] : [4, 3, 2]);
      expect(shown.nextGenerationCursor).toBe(page === "history" ? 3 : 2);

      const earlier = review(24);
      earlier.history = [productRow(18)];
      s.reply(earlier);
      await s.session.load({ generation: 4, beforeRevision: shown.nextHistoryCursor! });
      expect(s.session.state.data?.history?.map((row) => row.revision)).toEqual(page === "history" ? [24, 21, 19, 18] : [24, 21, 18]);
      expect(s.posts()).toHaveLength(0);
    },
  );

  it.each(["counterparty", "proposal"] as const)("a withheld reload discards a sensitive %s draft and nothing is written", async (kind) => {
    const s = scenario();
    const allowed = review(1);
    allowed.state.counterparty = { revision: 1, choice: unresolved, reason: null };
    await s.open(allowed, null);
    s.session.edit(
      kind === "counterparty"
        ? { kind, choice: { kind: "company", companyId: PRODUCT, contactId: PROPOSAL, selection: "manual" }, reason: "PRIVATE-REASON" }
        : companyProposalDraft("PRIVATE-NAME", "PRIVATE-REASON"),
    );
    s.reply(review(1));
    await s.session.load();
    await s.session.save(SENDER_HASH);

    expect(s.session.state.draft).toBeNull();
    expect(s.session.state.conflict).toBeNull();
    expect(s.posts()).toHaveLength(0);
  });

  it("loses company authority mid-write: the uncertain write stays opaque, its draft is gone and it is not resent", async () => {
    const s = scenario();
    const allowed = review(1);
    allowed.state.counterparty = { revision: 1, choice: unresolved, reason: null };
    await s.open(allowed, null);
    s.session.edit(companyProposalDraft("PRIVATE-NAME", "PRIVATE-REASON"));
    const denied = review(1);
    denied.operation = { operationId: op(1), status: "not_observed" };
    s.lose("uncertain acknowledgement");
    s.reply(denied);
    await s.session.save(SENDER_HASH);
    const pending = s.session.state.pending;

    s.reply(review(2));
    await s.session.retryExact();

    expect(s.fetcher).toHaveBeenCalledTimes(3);
    expect(s.session.state.draft).toBeNull();
    expect(s.session.state.pending).toBe(pending);
    expect(pending?.payload).toBe(s.fetcher.mock.calls[1]![1].body);
    expect(s.param(s.fetcher.mock.calls[2]!, "operationId")).toBe(pending!.command.operationId);
  });

  it("stops an operator who lost the companies permission from sending a company draft", async () => {
    const s = scenario();
    await s.open(withCompanyState(review(1)), companyProposalDraft("Acme", ""));

    s.session.setCompanyPermission(false);
    await s.session.save(SENDER_HASH);

    expect(s.session.state.draft).toBeNull();
    expect(s.posts()).toHaveLength(0);
  });
});

describe("paging while the document moves on", () => {
  it.each(
    ["history", "generations"].flatMap((page) => ["newer_generation", "newer_revision", "unavailable"].map((change) => ({ page, change }))),
  )("a later $change answer replaces the earlier $page page, keeps the draft in conflict and blocks the write", async ({ page, change }) => {
    const s = scenario();
    const original = review(24);
    original.history = [productRow(24), companyRow(23, "PRIVATE-OLD")];
    await s.open(original);
    const firstPage = review(24);
    firstPage.nextHistoryCursor = page === "history" ? 19 : 24;
    const latest: ReviewResponse =
      change === "unavailable"
        ? { schemaVersion: 1, status: "unavailable", currentGeneration: 5, eligibility: { canReview: false, reason: "completed_original_required" }, generations: firstPage.generations, nextGenerationCursor: null, operation: null }
        : review(25);
    if (change === "newer_generation") {
      latest.currentGeneration = 5;
      latest.historical = true;
      latest.eligibility.canReview = false;
    }
    s.reply(firstPage);
    s.reply(latest);
    await s.session.load(page === "history" ? { generation: 4, beforeRevision: 21 } : { generation: 4, beforeGeneration: 4 });

    const shown = s.session.state.data!;
    expect(shown.currentGeneration).toBe(latest.currentGeneration);
    expect(shown.revision).toBe(latest.revision);
    expect(shown.eligibility).toEqual(latest.eligibility);
    expect(hasReview(shown)).toBe(hasReview(latest));
    expect(s.session.state.conflict).toBe(change === "newer_revision" ? "revision" : "source");
    expect(s.session.state.draft).toEqual(itemDraft());
    expect(s.session.state.error).toBe("load");
    expect(JSON.stringify(shown)).not.toContain("PRIVATE-");

    await s.session.save(undefined, true);
    expect(s.fetcher).toHaveBeenCalledTimes(3);
  });

  it("adopts a committed receipt from a later authoritative read without writing again", async () => {
    const s = scenario();
    const original = review(24);
    original.history = [productRow(24), companyRow(23, "Retained company")];
    await s.open(original);
    await s.saveLostInTransit({ doc: original });
    const firstPage = review(24);
    firstPage.nextHistoryCursor = 19;
    firstPage.operation = { operationId: op(1), status: "not_observed" };
    const latest = review(25);
    latest.operation = { operationId: op(1), status: "committed", generation: 4, historical: false, receipt: productRow(25) };
    s.reply(firstPage);
    s.reply(latest);

    await s.session.load({ generation: 4, beforeRevision: 21 });

    expect(s.session.state.data?.revision).toBe(25);
    expect(s.session.state.recovery).toEqual(latest.operation);
    expect(s.session.state.pending).toBeNull();
    expect(s.session.state.draft).toBeNull();
    expect(s.session.state.saved).toBe(true);
    expect(s.posts()).toHaveLength(1);
  });

  it("refreshes the retained company rows that are on screen through bounded windows and drops stale labels", async () => {
    const s = scenario();
    const original = review(221);
    original.history = [productRow(221), companyRow(220, "Old label 220"), companyRow(50, "Old label 50")];
    original.nextHistoryCursor = 30;
    await s.open(original, null);
    const olderPage = review(221);
    olderPage.history = [productRow(29)];
    olderPage.nextHistoryCursor = 29;
    const upper = review(221);
    upper.history = [companyRow(220, "Current visible 220")];
    upper.nextHistoryCursor = 121;
    const lower = review(221);
    lower.history = [companyRow(50, "Current visible 50")];
    s.reply(olderPage);
    s.reply(upper);
    s.reply(lower);

    await s.session.load({ generation: 4, beforeRevision: 30 });

    const shown = JSON.stringify(s.session.state.data?.history);
    expect(s.session.state.data?.history?.map((row) => row.revision)).toEqual([221, 220, 50, 29]);
    expect(shown).toContain("Current visible 220");
    expect(shown).toContain("Current visible 50");
    expect(shown).not.toContain("Old label");
    const windows = s.fetcher.mock.calls.slice(2);
    expect(windows.map((call) => s.param(call, "beforeRevision"))).toEqual(["221", "51"]);
    expect(windows.every((call) => s.param(call, "limit") === "100")).toBe(true);
    expect(s.session.state.data?.nextHistoryCursor).toBe(29);
    expect(s.session.state.error).toBeNull();
  });

  it.each(["network", "changed_revision", "nonadvancing_cursor"])("hides unverified company history after a %s failure while product history stays", async (failure) => {
    const s = scenario();
    const original = review(24);
    original.history = [productRow(24), companyRow(23, "PRIVATE-COMPANY"), productRow(21)];
    original.nextHistoryCursor = 21;
    await s.open(original);
    const olderPage = review(24);
    olderPage.history = [productRow(19)];
    olderPage.nextHistoryCursor = 19;
    s.reply(olderPage);
    if (failure === "network") s.lose("revalidation read failed");
    else {
      const invalid = review(failure === "changed_revision" ? 25 : 24);
      invalid.nextHistoryCursor = 24;
      s.reply(invalid);
    }

    await s.session.load({ generation: 4, beforeRevision: 21 });

    expect(s.session.state.data?.history?.map((row) => row.revision)).toEqual([24, 21, 19]);
    expect(JSON.stringify(s.session.state.data?.history)).not.toContain("PRIVATE-");
    expect(s.session.state.error).toBe("load");
    expect(s.session.state.draft).toEqual(itemDraft());
    expect(s.fetcher).toHaveBeenCalledTimes(3);
    expect(s.posts()).toHaveLength(0);
  });

  it("drops a delayed history revalidation once the panel was closed and a newer generation opened", async () => {
    const s = scenario();
    const original = review(24);
    original.history = [productRow(24), companyRow(23, "PRIVATE-COMPANY")];
    await s.open(original);
    const olderPage = review(24);
    olderPage.history = [productRow(19)];
    olderPage.nextHistoryCursor = 19;
    let release!: (response: Response) => void;
    let started!: () => void;
    const revalidating = new Promise<void>((resolve) => (started = resolve));
    s.reply(olderPage);
    s.fetcher.mockImplementationOnce(() => {
      started();
      return new Promise<Response>((resolve) => (release = resolve));
    });
    const paging = s.session.load({ generation: 4, beforeRevision: 21 });
    await revalidating;

    s.session.suspend();
    const fresh = review(0, 5);
    fresh.currentGeneration = 5;
    s.reply(fresh);
    await s.session.activate();
    release(json(original));
    await paging;

    expect(s.session.state.data?.generation).toBe(5);
    expect(s.session.state.data?.history).toEqual([]);
    expect(s.session.state.conflict).toBe("source");
    expect(s.session.state.draft).toEqual(itemDraft());
  });
});
