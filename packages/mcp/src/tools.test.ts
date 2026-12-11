// Contract of the MCP tools toward the AI client and the HTTP client:
//  - which tools each connection mode exposes,
//  - what a tool accepts (schemas), and that a refused call never reaches HTTP,
//  - what it sends (body, idempotency key, deadline) and what it reports back on failure.
// That every tool reaches a route the API really serves is proven in api-route-contract.test.ts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { McpServer } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { z } from "zod";
import { ToplegenApiError, type RequestOptions, type ToplegenClient } from "./client.js";
import { registerToplegenTools } from "./tools.js";

type Call = { method: string; path: string; body?: unknown; options?: RequestOptions };
type ToolResult = { structuredContent?: Record<string, any>; isError?: boolean };
type Mode = "tenant" | "portal";

/** Registers every tool against a recording HTTP client; `failure` makes every request throw. */
function connect(mode: Mode = "tenant", failure?: Error, response: unknown = { ok: true }) {
  const tools = new Map<string, { config: { inputSchema?: unknown }; handler: (input: Record<string, unknown>) => Promise<ToolResult> }>();
  const server = {
    registerTool: (name: string, config: { inputSchema?: unknown }, handler: (input: Record<string, unknown>) => Promise<ToolResult>) => {
      tools.set(name, { config, handler });
    },
  } as unknown as McpServer;
  const calls: Call[] = [];
  const respond = async (call: Call) => {
    calls.push(call);
    if (failure) throw failure;
    return response;
  };
  const client = {
    get: (path: string, options?: RequestOptions) => respond({ method: "GET", path, options }),
    post: (path: string, body: unknown, options?: RequestOptions) => respond({ method: "POST", path, body, options }),
    patch: (path: string, body: unknown, options?: RequestOptions) => respond({ method: "PATCH", path, body, options }),
    delete: (path: string, options?: RequestOptions) => respond({ method: "DELETE", path, options }),
    makeIdempotencyKey: (prefix: string) => `${prefix}-generated-key`,
  } as unknown as ToplegenClient;
  registerToplegenTools(server, client, mode);

  const tool = (name: string) => {
    const found = tools.get(name);
    assert.ok(found, `${name} should be registered`);
    return found;
  };
  /** The input schema as the MCP SDK builds it: a zod object, or a zod object around a raw shape. */
  const schema = (name: string): z.ZodType => {
    const declared = tool(name).config.inputSchema;
    return declared instanceof z.ZodType ? declared : z.object((declared ?? {}) as z.ZodRawShape);
  };
  /** Calls a tool the way the SDK does: validate the input first, then run the handler. */
  const run = (name: string, input: Record<string, unknown>) => tool(name).handler(schema(name).parse(input) as Record<string, unknown>);
  return { tools, calls, tool, schema, run };
}

/** A real MCP server and client over an in-memory transport, to prove the SDK enforces our schemas. */
async function withSdk<T>(work: (caller: Client, calls: Call[]) => Promise<T>, getResponse: unknown = { ok: true }): Promise<T> {
  const server = new McpServer({ name: "tools-contract", version: "1" });
  const caller = new Client({ name: "tools-contract-caller", version: "1" });
  const { calls } = connectTo(server, getResponse);
  const [callerTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await Promise.all([server.connect(serverTransport), caller.connect(callerTransport)]);
    return await work(caller, calls);
  } finally {
    await caller.close();
    await server.close();
  }
}
function connectTo(server: McpServer, getResponse: unknown) {
  const calls: Call[] = [];
  const client = {
    get: async (path: string, options?: RequestOptions) => { calls.push({ method: "GET", path, options }); return getResponse; },
    post: async (path: string, body: unknown, options?: RequestOptions) => { calls.push({ method: "POST", path, body, options }); return { ok: true }; },
    patch: async (path: string, body: unknown, options?: RequestOptions) => { calls.push({ method: "PATCH", path, body, options }); return { ok: true }; },
    delete: async (path: string, options?: RequestOptions) => { calls.push({ method: "DELETE", path, options }); return { ok: true }; },
    makeIdempotencyKey: (prefix: string) => `${prefix}-generated-key`,
  } as unknown as ToplegenClient;
  registerToplegenTools(server, client, "tenant");
  return { calls };
}

const HASH = "a".repeat(64);
const UUID_1 = "11111111-1111-4111-8111-111111111111";
const UUID_2 = "22222222-2222-4222-8222-222222222222";
const UUID_3 = "33333333-3333-4333-8333-333333333333";
const THREAD = { threadId: "thread/1", messageId: "message/1" };
const THREAD_PATH = "/api/v1/inbox/thread%2F1/messages/message%2F1";
const REVISION_PROOF = { revisionId: "r1", revisionNo: 2, revisionSnapshotHash: HASH };
const PARTICIPANTS = {
  scheme: "dealer_sale",
  ...Object.fromEntries(["dealer", "endCustomer", "quoteRecipient", "buyerPayer", "shipTo", "pricingParty"].map((role) => [role, UUID_1])),
};
const PRODUCT_CREATE = { kind: "product.create", operationId: UUID_1, product: { internalCode: "SYNTHETIC", defaultName: "Synthetic", baseUom: "pcs", isActive: true } };
const REVIEW_COMMAND = {
  operationId: UUID_1, expectedGeneration: 1, expectedSourceHash: HASH, expectedRevision: 0,
  command: "item", itemId: UUID_2, expectedItemRevision: 0, action: "accept", productChoice: { kind: "unresolved" },
};
const ACTION_CONFIRMATION = { actionId: UUID_1, operationId: UUID_1, preparedHash: HASH, confirmed: true };

describe("RFQ customer correction and draft quantities", () => {
  it("requires one supported role, a real card reference, exact tax ID, reason, current version and explicit confirmation", () => {
    const { schema } = connect();
    const tool = schema("confirm_rfq_participant_correction");
    const valid = { id: UUID_2, role: "requester", companyId: UUID_1, taxId: "0012", reason: "Source corrected", expectedVersion: 3, confirmed: true, idempotencyKey: "correction-key" };
    assert.ok(tool.safeParse(valid).success);
    for (const change of [{ role: "dealer" }, { companyId: "Some Name" }, { taxId: 12 }, { taxId: "" }, { reason: " " }, { expectedVersion: -1 }, { confirmed: false }, { idempotencyKey: "  " }, { secondRole: "endCustomer" }]) {
      assert.equal(tool.safeParse({ ...valid, ...change }).success, false);
    }
  });

  it("transmits a reviewed correction through the real MCP SDK and rejects forged fields", async () => {
    await withSdk(async (caller, calls) => {
      const body = { role: "requester", companyId: UUID_1, taxId: "0012", reason: "Customer confirmed", expectedVersion: 3 };
      const cmd = { id: UUID_2, confirmed: true, idempotencyKey: "checked-correction", ...body };
      const impact = await caller.callTool({ name: "get_rfq_participant_correction_impact", arguments: { id: UUID_2 } });
      assert.ok(!impact.isError);
      const rejected = await caller.callTool({ name: "confirm_rfq_participant_correction", arguments: { ...cmd, actorId: UUID_3 } });
      assert.equal(rejected.isError, true);
      const applied = await caller.callTool({ name: "confirm_rfq_participant_correction", arguments: cmd });
      assert.ok(!applied.isError);
      assert.deepEqual(calls, [
        { method: "GET", path: `/api/v1/rfqs/${UUID_2}/participant-correction/impact`, options: undefined },
        { method: "PATCH", path: `/api/v1/rfqs/${UUID_2}/participant-correction`, body, options: { idempotencyKey: cmd.idempotencyKey, timeoutMs: 35_000 } },
      ]);
    });
  });

  it("passes missing and null quantities through staff and portal RFQs and explicitly priced quotation drafts", async () => {
    for (const [mode, name, fields] of [
      ["tenant", "create_rfq", { requesterCompanyId: UUID_1 }],
      ["tenant", "prepare_rfq", { requesterCompanyName: "Synthetic buyer" }],
      ["tenant", "confirm_quotation", { confirmed: true, requesterCompanyName: "Synthetic buyer", currencyCode: "ILS" }],
      ["portal", "portal_create_rfq", {}],
    ] as const) {
      const { run, calls, schema } = connect(mode);
      const line = { requestedText: "Synthetic part", ...(name === "confirm_quotation" ? { unitPrice: 2 } : {}) };
      await run(name, { ...fields, lines: [line, { ...line, quantity: null }] });
      const sent = calls[0]?.body as { lines: Record<string, unknown>[] };
      assert.equal("quantity" in sent.lines[0]!, false);
      assert.equal(sent.lines[1]!.quantity, null);
      if (name === "confirm_quotation") assert.equal(schema(name).safeParse({ ...fields, lines: [line], copyRfqLines: true }).success, false);
      for (const quantity of [0, -1, "unknown", 1e9 + 1, 0.0000001]) assert.equal(schema(name).safeParse({ ...fields, lines: [{ ...line, quantity }] }).success, false);
    }
  });
});

describe("employee credential administration", () => {
  const target = { userId: UUID_1, credentialId: UUID_2, kind: "personal-tokens", confirmed: true };

  it("returns the API's safe employee credential summaries without replacing them", async () => {
    const summary = {
      userId: UUID_1,
      personalTokens: [{ id: UUID_2, name: "Synthetic PAT", prefix: "tlp_test", createdAt: "2026-11-07T00:00:00Z",
        lastUsedAt: null, expiresAt: "2026-12-07T00:00:00Z", revokedAt: null }],
      mcpConnections: [{ id: UUID_3, clientName: "Synthetic MCP", scope: "toplegen", refreshPolicy: "rotating",
        createdAt: "2026-11-07T00:00:00Z", lastUsedAt: null, expiresAt: "2026-12-07T00:00:00Z" }],
    };
    const { run, calls } = connect("tenant", undefined, summary);

    const result = await run("list_user_credentials", { userId: UUID_1 });

    assert.equal(result.isError, undefined);
    assert.deepEqual(result.structuredContent, { result: summary });
    assert.deepEqual(calls, [{ method: "GET", path: `/users/${UUID_1}/credentials`, options: undefined }]);
  });

  for (const kind of ["personal-tokens", "mcp-connections"]) {
    it(`revokes exactly the supplied employee's ${kind} credential with one bodyless DELETE`, async () => {
      const { run, calls } = connect();

      const result = await run("revoke_user_credential", { ...target, kind });

      assert.equal(result.isError, undefined);
      assert.deepEqual(result.structuredContent, { result: { ok: true } });
      assert.deepEqual(calls, [{ method: "DELETE", path: `/users/${UUID_1}/credentials/${kind}/${UUID_2}`, options: undefined }]);
    });
  }

  it("rejects missing, non-UUID or forged selectors and implicit confirmation before HTTP", async () => {
    await withSdk(async (caller, calls) => {
      const invalid: Array<[string, Record<string, unknown>]> = [
        ["list_user_credentials", {}],
        ["list_user_credentials", { userId: "../other" }],
        ["list_user_credentials", { userId: UUID_1, actorId: UUID_3 }],
        ...[undefined, false, "true", 1, null].map((confirmed): [string, Record<string, unknown>] =>
          ["revoke_user_credential", { ...target, confirmed }]),
        ["revoke_user_credential", { ...target, userId: `${UUID_1}/other` }],
        ["revoke_user_credential", { ...target, credentialId: "../other" }],
        ["revoke_user_credential", { ...target, credentialId: undefined }],
        ["revoke_user_credential", { ...target, userId: undefined }],
        ["revoke_user_credential", { ...target, kind: undefined }],
        ["revoke_user_credential", { ...target, kind: "service-tokens" }],
        ["revoke_user_credential", { ...target, kind: "personal-tokens/../../mcp-connections" }],
        ["revoke_user_credential", { ...target, actorId: UUID_3 }],
      ];
      for (const [name, input] of invalid) {
        const result = await caller.callTool({ name, arguments: input });
        assert.equal(result.isError, true, JSON.stringify({ name, input }));
      }
      assert.deepEqual(calls, []);
    });
  });

  it("offers neither tool to portal users and rejects their invocation before HTTP", () => {
    const portal = connect("portal");
    for (const name of ["list_user_credentials", "revoke_user_credential"]) {
      assert.equal(portal.tools.has(name), false);
      assert.throws(() => portal.run(name, target), /should be registered/);
    }
    assert.deepEqual(portal.calls, []);
  });

  for (const status of [403, 404, 503]) {
    for (const name of ["list_user_credentials", "revoke_user_credential"]) {
      it(`${name} retains HTTP ${status} and the backend reason after one attempt`, async () => {
        const payload = { statusCode: status, message: "Synthetic credential refusal" };
        const { run, calls } = connect("tenant", new ToplegenApiError("refused", status, payload));

        const result = await run(name, name === "list_user_credentials" ? { userId: UUID_1 } : target);

        assert.equal(result.isError, true);
        assert.deepEqual(result.structuredContent, { status, error: payload });
        assert.equal(calls.length, 1);
      });
    }
  }

  it("reports a lost revoke acknowledgement without claiming success or retrying", async () => {
    const { run, calls } = connect("tenant", new TypeError("credential acknowledgement lost"));

    const result = await run("revoke_user_credential", target);

    assert.equal(result.isError, true);
    assert.deepEqual(result.structuredContent, { error: { message: "credential acknowledgement lost" } });
    assert.equal(calls.length, 1);
  });
});

describe("reviewed RFQ draft notes", () => {
  const action = {
    operationId: UUID_1, reviewId: UUID_2, kind: "rfq.create", expectedGeneration: 1,
    expectedSourceHash: HASH, expectedOriginalHash: "b".repeat(64), expectedReviewRevision: 0, expectedCounterpartyRevision: 0,
    items: [{ originalItemId: UUID_3, expectedRevision: 0 }],
    operatorInput: { responsibleUserId: UUID_1, responsibleRoleCode: "sales", nextAction: "Review RFQ", sourceNotes: "Email source context" },
  };

  for (const notes of [undefined, "", "  Operator RFQ notes\nKeep separate from source context  "]) {
    it(`forwards ${notes === undefined ? "omitted" : notes === "" ? "empty" : "explicit"} notes separately from sourceNotes`, async () => {
      const { run, calls } = connect();
      const command = { ...action, operatorInput: { ...action.operatorInput, ...(notes === undefined ? {} : { notes }) } };

      const result = await run("inbox_extraction_action_prepare", { ...THREAD, confirmed: true, action: command });

      assert.equal(result.isError, undefined);
      assert.deepEqual(calls, [{ method: "POST", path: `${THREAD_PATH}/extraction/actions/prepare`, body: command, options: undefined }]);
    });
  }

  it("rejects non-string notes before HTTP", () => {
    const { run, calls } = connect();
    for (const notes of [null, 7, {}, false]) {
      assert.throws(() => run("inbox_extraction_action_prepare", {
        ...THREAD, confirmed: true, action: { ...action, operatorInput: { ...action.operatorInput, notes } },
      }));
    }
    assert.deepEqual(calls, []);
  });
});

describe("tool surface per connection mode", () => {
  const TENANT_TOOLS = [
    "list_eligible_trade_contracts", "list_eligible_contract_shipments", "list_contract_documents", "link_direct_trade_contract",
    "add_direct_trade_source_mail",
    "preview_customer_po_import", "get_customer_po_import", "apply_customer_po_import",
    "attach_customer_po_buyer_evidence", "resolve_customer_po_buyer",
    "trade_analytics", "get_meeting_report", "list_meeting_report_rows",
    // documents
    "document_artifact_sources", "document_artifact_candidates", "document_artifact_get", "document_artifact_prepare",
    "document_artifact_confirm", "document_artifact_unpublish",
    // inventory
    "inventory_capabilities", "list_inventory_balances", "list_inventory_movements", "prepare_inventory_action",
    "confirm_inventory_action", "get_inventory_action",
    // participants and conversion
    "get_rfq_participant_correction_impact", "confirm_rfq_participant_correction", "confirm_rfq_participants", "confirm_quotation_participants", "get_quotation_conversion_preview", "confirm_quotation_conversion",
    // email extraction and reviewed actions
    "inbox_extraction_action_prepare", "inbox_extraction_action_get", "inbox_extraction_action_confirm", "inbox_extraction_get",
    "inbox_extraction_run", "inbox_extraction_review_get", "inbox_extraction_review_update", "email_extraction_settings_get",
    "email_extraction_settings_update",
    // employee credential administration
    "list_user_credentials", "revoke_user_credential",
    // inbox, companies, products
    "inbox_list", "inbox_get", "inbox_set_outcome", "list_companies", "resolve_company", "create_company", "update_company",
    "list_products", "resolve_product", "list_currencies", "record_manual_supplier_response",
    // rfqs and tasks
    "list_rfqs", "get_rfq", "prepare_rfq", "confirm_rfq", "create_rfq", "update_rfq_status", "list_my_tasks", "get_task", "update_task", "create_corrective_action_task",
    // quotations
    "list_quotations", "get_quotation", "confirm_quotation_from_awarded_rfq", "confirm_quotation", "request_quotation_approval",
    "approve_quotation", "reject_quotation_approval",
    // orders, procurement, logistics, finance
    "list_sales_orders", "get_sales_order", "update_sales_order_notes", "get_sales_order_demand_eligible_suppliers", "create_sales_order_demand_inquiries",
    "list_purchase_orders", "get_purchase_order", "list_direct_trade_records", "get_direct_trade_record", "create_direct_trade_record",
    "correct_direct_trade_buyer_name", "void_direct_trade_record", "restore_direct_trade_record", "list_shipments", "get_shipment", "get_balances", "get_management_dashboard",
  ];
  const PORTAL_TOOLS = [
    "portal_get_me", "portal_list_orders", "portal_get_order", "portal_list_shipments", "portal_get_shipment", "portal_list_documents",
    "portal_get_balance", "portal_list_rfqs", "portal_create_rfq", "portal_list_quotations", "portal_get_quotation",
    "portal_accept_quotation", "portal_decline_quotation", "portal_discuss_quotation",
  ];

  it("exposes exactly the intended tools to a tenant user", () => {
    assert.deepEqual([...connect("tenant").tools.keys()].sort(), [...TENANT_TOOLS].sort());
  });

  it("carries exact supplier tiers and requires an explicit pricing method and confirmation", async () => {
    const { schema, run, calls } = connect("tenant");
    const name = "record_manual_supplier_response";
    const line = { inquiryLineId: UUID_2, disposition: "quoted", description: "Demo insert", quotedQty: "20", currencyCode: "USD",
      priceSchedule: { mode: "graduated", tiers: [{ fromQuantity: "1", unitPrice: "12.500001" }, { fromQuantity: "20", unitPrice: "11" }] } };
    const response = { sourceChannel: "manual", sourceOccurredAt: "2026-12-11T08:00:00Z", senderSnapshot: "Demo seller", attestationNote: "Terms read back", responseText: "Confirmed tier prices", lines: [line] };
    const input = { inquiryId: UUID_1, confirmed: true, idempotencyKey: "record-demo-offer", response };
    assert.equal(schema(name).safeParse({ ...input, confirmed: false }).success, false);
    assert.equal(schema(name).safeParse({ ...input, response: { ...response, lines: [{ ...line, priceSchedule: { tiers: line.priceSchedule.tiers } }] } }).success, false);
    await run(name, input);
    assert.deepEqual(calls, [{ method: "POST", path: `/api/v1/supplier-inquiries/${UUID_1}/manual-responses`, body: response, options: { idempotencyKey: input.idempotencyKey } }]);
    assert.equal(connect("portal").tools.has(name), false);
  });

  it("advertises a read-only tenant currency directory and returns every entry from a single GET", async () => {
    const directory = { currencies: [
      { code: "EUR", name: "Euro", symbol: "€" },
      { code: "JPY", name: "Japanese yen", symbol: "¥" },
    ] };
    await withSdk(async (caller, calls) => {
      const { tools } = await caller.listTools();
      const tool = tools.find(item => item.name === "list_currencies");
      assert.ok(tool);
      assert.equal(tool.annotations?.readOnlyHint, true);
      assert.equal(tool.annotations?.openWorldHint, false);
      assert.deepEqual(tool.inputSchema.properties, {});
      assert.equal(tool.inputSchema.additionalProperties, false);
      const result = await caller.callTool({ name: "list_currencies" });
      assert.notEqual(result.isError, true);
      assert.deepEqual(result.structuredContent, { result: directory });
      assert.deepEqual(result.content, [{ type: "text", text: JSON.stringify(directory, null, 2) }]);
      assert.deepEqual(calls, [{ method: "GET", path: "/api/v1/reference-data/currencies", options: undefined }]);
    }, directory);
    assert.equal(connect("portal").tools.has("list_currencies"), false);
  });

  it("reads trade aggregates through the selected side and forwards the period", async () => {
    await withSdk(async (caller, calls) => {
      const query = { from: "2026-01-01", to: "2026-01-31", by: "company" };
      for (const side of ["sales", "purchases"]) {
        const result = await caller.callTool({ name: "trade_analytics", arguments: { side, ...query } });
        assert.notEqual(result.isError, true);
      }
      assert.deepEqual(calls, ["sales", "purchases"].map(side => ({
        method: "GET", path: `/api/v1/analytics/trade/${side}`, options: { query },
      })));
    });
  });

  it("reads meeting summaries and source rows using matching calendar filters", async () => {
    await withSdk(async (caller, calls) => {
      const query = { period: "month", anchor: "2026-11-30", includeUat: false };
      const rows = { ...query, section: "funnel", comparison: "current", stage: "quote", issue: "missing_rate", offset: 5, limit: 10 };
      for (const [name, args] of [["get_meeting_report", query], ["list_meeting_report_rows", rows]] as const) {
        const result = await caller.callTool({ name, arguments: args });
        assert.notEqual(result.isError, true);
      }
      assert.deepEqual(calls, [
        { method: "GET", path: "/api/v1/analytics/meeting", options: { query } },
        { method: "GET", path: "/api/v1/analytics/meeting/rows", options: { query: rows } },
      ]);
    });
  });

  it("exposes exactly the bounded portal tools to a portal user, and no tenant tool", () => {
    const portal = connect("portal");

    assert.deepEqual([...portal.tools.keys()].sort(), [...PORTAL_TOOLS].sort());
    for (const name of TENANT_TOOLS) assert.equal(portal.tools.has(name), false, `${name} must not be offered to a portal user`);
  });

  it("never offers a portal tool to a tenant user, nor a quotation tool that would invent a price", () => {
    const tenant = connect("tenant");

    for (const name of PORTAL_TOOLS) assert.equal(tenant.tools.has(name), false, name);
    assert.equal(tenant.tools.has("prepare_quotation_from_rfq"), false);
    assert.equal(tenant.tools.has("portal_confirm_delivery"), false);
  });

  it("gives an AI client no way to set executor identity on a task", () => {
    const shape = connect().tool("update_task").config.inputSchema as Record<string, unknown>;

    assert.equal("executorType" in shape, false);
    assert.equal("executorId" in shape, false);
  });
});

describe("confirmation before changing business data", () => {
  const CONFIRMED_TOOLS: Array<[Mode, string]> = [
    ["tenant", "update_sales_order_notes"],
    ["tenant", "inbox_set_outcome"], ["tenant", "create_company"], ["tenant", "update_company"], ["tenant", "confirm_rfq"],
    ["tenant", "confirm_quotation_from_awarded_rfq"], ["tenant", "confirm_quotation"], ["tenant", "confirm_quotation_conversion"],
    ["tenant", "confirm_rfq_participant_correction"], ["tenant", "confirm_rfq_participants"], ["tenant", "confirm_quotation_participants"], ["tenant", "confirm_inventory_action"],
    ["tenant", "inbox_extraction_run"], ["tenant", "email_extraction_settings_update"], ["tenant", "inbox_extraction_review_update"],
    ["tenant", "inbox_extraction_action_prepare"], ["portal", "portal_accept_quotation"], ["portal", "portal_decline_quotation"],
    ["portal", "portal_discuss_quotation"],
    ["tenant", "revoke_user_credential"],
  ];

  for (const [mode, name] of CONFIRMED_TOOLS) {
    it(`${name} accepts only an explicit confirmed:true`, () => {
      const { tool } = connect(mode);
      const declared = tool(name).config.inputSchema;
      const shape = (declared instanceof z.ZodObject ? declared.shape : declared) as Record<string, z.ZodType>;

      assert.ok(shape.confirmed, `${name} must declare confirmed`);
      assert.equal(shape.confirmed.safeParse(true).success, true);
      for (const refused of [false, undefined, "true", 1, null]) assert.equal(shape.confirmed.safeParse(refused).success, false, String(refused));
    });
  }

  it("is also required inside the nested confirmation of a reviewed email action", () => {
    const { schema } = connect();
    const address = { ...THREAD };

    assert.equal(schema("inbox_extraction_action_confirm").safeParse({ ...address, confirmation: ACTION_CONFIRMATION }).success, true);
    assert.equal(schema("inbox_extraction_action_confirm").safeParse({ ...address, confirmation: { ...ACTION_CONFIRMATION, confirmed: false } }).success, false);
    assert.equal(schema("inbox_extraction_action_confirm").safeParse({ ...address, confirmation: { ...ACTION_CONFIRMATION, forgedActor: UUID_1 } }).success, false);
  });

  it("is enforced by the MCP SDK, so a refused call never reaches the API", async () => {
    await withSdk(async (caller, calls) => {
      const invalid: Array<[string, Record<string, unknown>]> = [
        ["confirm_inventory_action", { kind: "product.create", actionId: UUID_2, operationId: UUID_1, previewHash: HASH, confirmed: false }],
        ["prepare_inventory_action", { command: { kind: "inventory.current_balance", operationId: UUID_1, mode: "current_balance", sourceReference: "Synthetic",
          observedAt: "2026-10-15T10:00:00Z", lines: [{ productId: UUID_2, uom: "pcs", countedQuantity: 3 }], kits: [], excludedProductIds: [] } }],
        ["inbox_extraction_run", THREAD],
        ["inbox_extraction_run", { ...THREAD, confirmed: true, mode: "refresh_sources" }],
        ["inbox_extraction_run", { ...THREAD, confirmed: true, rerank: "true" }],
        ["email_extraction_settings_update", { expectedPolicyHash: HASH, confidenceThreshold: 0.8, falseSkuPatterns: [] }],
        ["inbox_extraction_review_update", { ...THREAD, reviewCommand: REVIEW_COMMAND }],
        ["inbox_extraction_review_update", { ...THREAD, confirmed: false, reviewCommand: REVIEW_COMMAND }],
      ];
      for (const [name, args] of invalid) {
        const refused = await caller.callTool({ name, arguments: args });
        assert.equal(refused.isError, true, `${name} ${JSON.stringify(args)}`);
      }
      assert.equal(calls.length, 0);

      const accepted = await caller.callTool({ name: "inbox_extraction_run", arguments: { ...THREAD, confirmed: true, rerank: false } });
      assert.notEqual(accepted.isError, true);
      assert.deepEqual(calls, [{ method: "POST", path: `${THREAD_PATH}/extraction`, body: { rerank: false }, options: undefined }]);
    });
  });
});

describe("what a tool sends to the API", () => {
  type Case = { tool: string; mode?: Mode; input: Record<string, unknown>; expected: Call };
  const cases: Case[] = [
    // reads
    { tool: "inbox_list", input: { status: "new", limit: 20 }, expected: { method: "GET", path: "/api/v1/inbox", options: { query: { status: "new", limit: 20 } } } },
    { tool: "inbox_get", input: { threadId: "thread/1" }, expected: { method: "GET", path: "/api/v1/inbox/thread%2F1", options: undefined } },
    { tool: "get_quotation_conversion_preview", input: { id: "q" }, expected: { method: "GET", path: "/api/v1/quotations/q/conversion-preview", options: undefined } },
    { tool: "get_sales_order_demand_eligible_suppliers", input: { demandGroupId: "demand/group-1" },
      expected: { method: "GET", path: "/api/v1/procurement/demand-groups/demand%2Fgroup-1/eligible-suppliers", options: undefined } },
    { tool: "list_direct_trade_records", input: { includeVoided: true, limit: 20 },
      expected: { method: "GET", path: "/api/v1/direct-trade-records", options: { query: { includeVoided: true, limit: 20 } } } },
    { tool: "list_quotations", input: { linkedRfqId: "  rfq/opaque-1  ", companyId: "customer-1", status: "draft", q: "source note", limit: 20, offset: 5 },
      expected: { method: "GET", path: "/api/v1/quotations", options: { query: { linkedRfqId: "rfq/opaque-1", companyId: "customer-1", status: "draft", q: "source note", limit: 20, offset: 5 } } } },
    { tool: "inbox_extraction_get", input: THREAD, expected: { method: "GET", path: `${THREAD_PATH}/extraction`, options: undefined } },
    { tool: "email_extraction_settings_get", input: {}, expected: { method: "GET", path: "/api/v1/settings/email-extraction", options: undefined } },
    { tool: "inbox_extraction_review_get", input: { ...THREAD, generation: 0, beforeRevision: 2, beforeGeneration: 1, limit: 20, operationId: UUID_1 },
      expected: { method: "GET", path: `${THREAD_PATH}/extraction/review`, options: { query: { generation: 0, beforeRevision: 2, beforeGeneration: 1, limit: 20, operationId: UUID_1 } } } },
    { tool: "inbox_extraction_action_get", input: { threadId: "thread/a", messageId: "message?x", selector: { operationId: UUID_1 } },
      expected: { method: "GET", path: "/api/v1/inbox/thread%2Fa/messages/message%3Fx/extraction/actions", options: { query: { operationId: UUID_1 } } } },
    { tool: "get_inventory_action", input: { kind: "product.create", operationId: UUID_2, by: "action" },
      expected: { method: "GET", path: "/api/v1/inventory/actions/lookup", options: { timeoutMs: 15_000, query: { kind: "product.create", operationId: UUID_2, by: "action" } } } },
    // writes: the confirmation flag and routing fields never travel in the body; a generated key is used unless the caller supplies one
    { tool: "inbox_set_outcome", input: { confirmed: true, threadId: "thread-1", outcome: "no_action_required", expectedVersion: "2026-08-15T00:00:00.000Z", reason: "Delivery notification" },
      expected: { method: "POST", path: "/api/v1/inbox/thread-1/outcome", body: { outcome: "no_action_required", expectedVersion: "2026-08-15T00:00:00.000Z", reason: "Delivery notification" },
        options: { idempotencyKey: "inbox-outcome-generated-key" } } },
    { tool: "create_company", input: { confirmed: true, displayName: "QMX-PAL", roles: ["supplier"], countryCode: "IL" },
      expected: { method: "POST", path: "/api/v1/companies", body: { displayName: "QMX-PAL", roles: ["supplier"], countryCode: "IL" }, options: { idempotencyKey: "company-create-generated-key" } } },
    { tool: "update_company", input: { confirmed: true, id: "company/1", addresses: [], notes: "Verified supplier", idempotencyKey: "company-update-1" },
      expected: { method: "PATCH", path: "/api/v1/companies/company%2F1", body: { addresses: [], notes: "Verified supplier" }, options: { idempotencyKey: "company-update-1" } } },
    { tool: "update_sales_order_notes", input: { confirmed: true, id: "order/1", notes: "Internal note", expectedUpdatedAt: "2026-12-08T00:00:00.000Z" },
      expected: { method: "PATCH", path: "/api/v1/sales-orders/order%2F1/notes", body: { notes: "Internal note", expectedUpdatedAt: "2026-12-08T00:00:00.000Z" }, options: { idempotencyKey: "sales-order-notes-generated-key" } } },
    { tool: "update_task", input: { id: "task/1", status: "waiting" },
      expected: { method: "PATCH", path: "/api/v1/tasks/task%2F1", body: { status: "waiting" }, options: { idempotencyKey: "task-update-generated-key" } } },
    { tool: "update_task", input: { id: "task/1", correctiveAction: { action: "not_required", revision: 1, rationale: "Duplicate incident verified" } },
      expected: { method: "PATCH", path: "/api/v1/tasks/task%2F1", body: { correctiveAction: { action: "not_required", revision: 1, rationale: "Duplicate incident verified" } }, options: { idempotencyKey: "task-update-generated-key" } } },
    { tool: "confirm_quotation_from_awarded_rfq", input: { confirmed: true, rfqId: "rfq/1" },
      expected: { method: "POST", path: "/api/v1/quotations/from-rfq/rfq%2F1", body: {}, options: { idempotencyKey: "quotation-from-rfq-generated-key" } } },
    { tool: "confirm_quotation", input: { confirmed: true, requesterCompanyName: "Technoliga", currencyCode: "EUR", notes: "Source: attached customer quotation",
        lines: [{ requestedText: "QMX-PAL item", quantity: 1, uom: "pcs", unitPrice: 2460 }], idempotencyKey: "quotation-create-1" },
      expected: { method: "POST", path: "/api/v1/quotations", body: { requesterCompanyName: "Technoliga", currencyCode: "EUR", notes: "Source: attached customer quotation",
        lines: [{ requestedText: "QMX-PAL item", quantity: 1, uom: "pcs", unitPrice: 2460 }] }, options: { idempotencyKey: "quotation-create-1" } } },
    { tool: "confirm_quotation", input: { confirmed: true, requesterCompanyName: "Customer", requesterCompanyId: "customer-1", linkedRfqId: "  rfq/opaque-1  ", currencyCode: "EUR",
        lines: [{ requestedText: "Item", quantity: 2, unitPrice: 25 }] },
      expected: { method: "POST", path: "/api/v1/quotations", body: { requesterCompanyName: "Customer", requesterCompanyId: "customer-1", linkedRfqId: "rfq/opaque-1", currencyCode: "EUR",
        lines: [{ requestedText: "Item", quantity: 2, unitPrice: 25 }] }, options: { idempotencyKey: "quotation-create-generated-key" } } },
    { tool: "request_quotation_approval", input: { id: "quotation-1", revisionId: "revision-2", revisionNo: 2, revisionSnapshotHash: "snap", reason: "Check margin" },
      expected: { method: "POST", path: "/api/v1/quotations/quotation-1/request-approval", body: { revisionId: "revision-2", revisionNo: 2, revisionSnapshotHash: "snap", reason: "Check margin" },
        options: { idempotencyKey: "quotation-request-approval-generated-key" } } },
    { tool: "approve_quotation", input: { id: "quotation-1", revisionId: "revision-2", revisionNo: 2, reason: "Within policy", idempotencyKey: "same-business-submission" },
      expected: { method: "POST", path: "/api/v1/quotations/quotation-1/approve", body: { revisionId: "revision-2", revisionNo: 2, reason: "Within policy" }, options: { idempotencyKey: "same-business-submission" } } },
    { tool: "reject_quotation_approval", input: { id: "quotation-1", revisionId: "revision-2", revisionNo: 2 },
      expected: { method: "POST", path: "/api/v1/quotations/quotation-1/reject-approval", body: { revisionId: "revision-2", revisionNo: 2 }, options: { idempotencyKey: "quotation-reject-generated-key" } } },
    { tool: "create_sales_order_demand_inquiries", input: { demandGroupId: "demand/group-1", selections: [{ supplierCompanyId: "supplier-1", demandItemIds: ["demand-item-1"] }],
        notes: "Draft supplier inquiries", idempotencyKey: "stable-demand-submission" },
      expected: { method: "POST", path: "/api/v1/procurement/demand-groups/demand%2Fgroup-1/inquiries",
        body: { selections: [{ supplierCompanyId: "supplier-1", demandItemIds: ["demand-item-1"] }], notes: "Draft supplier inquiries" }, options: { idempotencyKey: "stable-demand-submission" } } },
    { tool: "create_direct_trade_record", input: { mode: "direct_active", supplierCompanyName: "KOVA", purchaseCurrencyCode: "EUR", carrierName: "UPS", trackingRef: "1ZW934660465379438",
        idempotencyKey: "direct-trade-import-invoice-300726", lines: [{ description: "Cutting tools", quantity: 1, uom: "lot" }] },
      expected: { method: "POST", path: "/api/v1/direct-trade-records", body: { mode: "direct_active", supplierCompanyName: "KOVA", purchaseCurrencyCode: "EUR", carrierName: "UPS",
        trackingRef: "1ZW934660465379438", lines: [{ description: "Cutting tools", quantity: 1, uom: "lot" }] }, options: { idempotencyKey: "direct-trade-import-invoice-300726" } } },
    { tool: 'list_eligible_trade_contracts', input: { customerCompanyId: UUID_3, offset: 200 },
      expected: { method: 'GET', path: '/api/v1/trade-contracts/eligible', options: { query: { customerCompanyId: UUID_3, offset: 200 } } } },
    { tool: 'list_contract_documents', input: { contractId: UUID_3, section: 'shipments', offset: 100 },
      expected: { method: 'GET', path: `/api/v1/trade-contracts/${UUID_3}/shipments`, options: { query: { offset: 100 } } } },
    { tool: 'link_direct_trade_contract', input: { id: UUID_3, contractId: UUID_3, shipmentIds: [UUID_3], confirmed: true, expectedUpdatedAt: '2026-12-11T00:00:00.000Z' },
      expected: { method: 'PATCH', path: `/api/v1/trade-contracts/trades/${UUID_3}/link`, body: { contractId: UUID_3, shipmentIds: [UUID_3], expectedUpdatedAt: '2026-12-11T00:00:00.000Z' }, options: undefined } },
    { tool: "correct_direct_trade_buyer_name", input: { id: UUID_3, confirmed: true, expectedUpdatedAt: "2026-12-08T06:00:00.000Z", customerCompanyName: "  Buyer Two  ", reason: "  Verified buyer name  ", idempotencyKey: "buyer-op" },
      expected: { method: "PATCH", path: `/api/v1/direct-trade-records/${UUID_3}/buyer-name`, body: { expectedUpdatedAt: "2026-12-08T06:00:00.000Z", customerCompanyName: "Buyer Two", reason: "Verified buyer name" }, options: { idempotencyKey: "buyer-op" } } },
    { tool: "create_direct_trade_record", input: { mode: "historical_completed", supplierCompanyName: "Synthetic supplier", purchaseCurrencyCode: "EUR",
        saleTotalAmount: 0, saleCurrencyCode: "ILS", idempotencyKey: "undated-sale", lines: [{ description: "Valve", quantity: 1, uom: "pcs" }] },
      expected: { method: "POST", path: "/api/v1/direct-trade-records", body: { mode: "historical_completed", supplierCompanyName: "Synthetic supplier",
        purchaseCurrencyCode: "EUR", saleTotalAmount: 0, saleCurrencyCode: "ILS", lines: [{ description: "Valve", quantity: 1, uom: "pcs" }] }, options: { idempotencyKey: "undated-sale" } } },
    { tool: 'add_direct_trade_source_mail', input: { id: UUID_3, expectedUpdatedAt: '2026-12-08T00:00:00.000Z', idempotencyKey: 'source-mail-one',
        sourceMail: { kind: 'provider', provider: 'gmail', mailbox: 'operator@example.test', externalId: '18ba9dd789aa120d' } },
      expected: { method: 'PATCH', path: `/api/v1/direct-trade-records/${UUID_3}/source-mail`, body: { expectedUpdatedAt: '2026-12-08T00:00:00.000Z',
        sourceMail: { kind: 'provider', provider: 'gmail', mailbox: 'operator@example.test', externalId: '18ba9dd789aa120d' } }, options: { idempotencyKey: 'source-mail-one' } } },
    { tool: "void_direct_trade_record", input: { id: UUID_3, reason: "  Duplicate of TRD-2026-0146  " },
      expected: { method: "PATCH", path: `/api/v1/direct-trade-records/${UUID_3}/void`, body: { reason: "Duplicate of TRD-2026-0146" }, options: { idempotencyKey: "direct-trade-void-generated-key" } } },
    { tool: "restore_direct_trade_record", input: { id: UUID_3, reason: "Voided the original instead of the twin" },
      expected: { method: "PATCH", path: `/api/v1/direct-trade-records/${UUID_3}/restore`, body: { reason: "Voided the original instead of the twin" }, options: { idempotencyKey: "direct-trade-restore-generated-key" } } },
    // writes whose acknowledgement may be lost carry a deadline and never invent a key
    { tool: "get_rfq_participant_correction_impact", input: { id: UUID_2 },
      expected: { method: "GET", path: `/api/v1/rfqs/${UUID_2}/participant-correction/impact`, options: undefined } },
    { tool: "confirm_rfq_participant_correction", input: { confirmed: true, id: UUID_2, idempotencyKey: "correction", role: "endCustomer", companyId: UUID_1, taxId: "00123", reason: "Customer confirmed the end user", expectedVersion: 4 },
      expected: { method: "PATCH", path: `/api/v1/rfqs/${UUID_2}/participant-correction`, body: { role: "endCustomer", companyId: UUID_1, taxId: "00123", reason: "Customer confirmed the end user", expectedVersion: 4 }, options: { idempotencyKey: "correction", timeoutMs: 35_000 } } },
    { tool: "confirm_rfq_participants", input: { confirmed: true, id: "r/1", idempotencyKey: "one", expectedVersion: 0, participants: PARTICIPANTS },
      expected: { method: "PATCH", path: "/api/v1/rfqs/r%2F1/participants", body: { expectedVersion: 0, participants: PARTICIPANTS }, options: { idempotencyKey: "one", timeoutMs: 35_000 } } },
    { tool: "confirm_quotation_participants", input: { confirmed: true, id: "q", idempotencyKey: "two", revisionId: "r1", revisionNo: 2, baseSnapshotHash: HASH, participants: PARTICIPANTS },
      expected: { method: "PATCH", path: "/api/v1/quotations/q/participants", body: { revisionId: "r1", revisionNo: 2, baseSnapshotHash: HASH, participants: PARTICIPANTS },
        options: { idempotencyKey: "two", timeoutMs: 35_000 } } },
    { tool: "confirm_quotation_conversion", input: { confirmed: true, id: "q", idempotencyKey: "three", ...REVISION_PROOF },
      expected: { method: "POST", path: "/api/v1/sales-orders/from-quotation/q", body: REVISION_PROOF, options: { idempotencyKey: "three", timeoutMs: 35_000 } } },
    { tool: "portal_accept_quotation", mode: "portal", input: { confirmed: true, id: "quotation/1", idempotencyKey: "portal-decision-1", revision: REVISION_PROOF },
      expected: { method: "POST", path: "/portal/api/v1/quotations/quotation%2F1/accept", body: { revision: REVISION_PROOF }, options: { idempotencyKey: "portal-decision-1", timeoutMs: 35_000 } } },
    { tool: "portal_decline_quotation", mode: "portal", input: { confirmed: true, id: "quotation/1", idempotencyKey: "portal-decision-2", revision: REVISION_PROOF, reason: "Too expensive" },
      expected: { method: "POST", path: "/portal/api/v1/quotations/quotation%2F1/decline", body: { revision: REVISION_PROOF, reason: "Too expensive" }, options: { idempotencyKey: "portal-decision-2", timeoutMs: 35_000 } } },
    { tool: "portal_discuss_quotation", mode: "portal", input: { confirmed: true, id: "quotation/1", idempotencyKey: "portal-decision-3", revision: REVISION_PROOF, message: "Please clarify delivery" },
      expected: { method: "POST", path: "/portal/api/v1/quotations/quotation%2F1/discuss", body: { message: "Please clarify delivery", revision: REVISION_PROOF }, options: { idempotencyKey: "portal-decision-3", timeoutMs: 35_000 } } },
    // extraction and inventory actions are never given an idempotency key of their own: the operation UUID in the body is the key
    { tool: "inbox_extraction_run", input: { ...THREAD, confirmed: true }, expected: { method: "POST", path: `${THREAD_PATH}/extraction`, body: {}, options: undefined } },
    { tool: "inbox_extraction_run", input: { ...THREAD, confirmed: true, mode: "refresh_sources", expectedGeneration: 0, expectedSourceHash: HASH, rerank: false },
      expected: { method: "POST", path: `${THREAD_PATH}/extraction`, body: { mode: "refresh_sources", expectedGeneration: 0, expectedSourceHash: HASH, rerank: false }, options: undefined } },
    { tool: "email_extraction_settings_update", input: { confirmed: true, expectedPolicyHash: HASH, confidenceThreshold: 0.9, falseSkuPatterns: [" Mixed CASE ", "😀"] },
      expected: { method: "PATCH", path: "/api/v1/settings/email-extraction", body: { expectedPolicyHash: HASH, confidenceThreshold: 0.9, falseSkuPatterns: [" Mixed CASE ", "😀"] }, options: undefined } },
    { tool: "inbox_extraction_review_update", input: { ...THREAD, confirmed: true, reviewCommand: { ...REVIEW_COMMAND, facts: { quantity: null, unitPrice: "999999999999.123456" } } },
      expected: { method: "POST", path: `${THREAD_PATH}/extraction/review`, body: { ...REVIEW_COMMAND, facts: { quantity: null, unitPrice: "999999999999.123456" } }, options: undefined } },
    { tool: "inbox_extraction_action_confirm", input: { threadId: "thread/a", messageId: "message?x", confirmation: ACTION_CONFIRMATION },
      expected: { method: "POST", path: "/api/v1/inbox/thread%2Fa/messages/message%3Fx/extraction/actions/confirm", body: ACTION_CONFIRMATION, options: undefined } },
    { tool: "prepare_inventory_action", input: { command: PRODUCT_CREATE },
      expected: { method: "POST", path: "/api/v1/inventory/actions/prepare", body: PRODUCT_CREATE, options: { timeoutMs: 30_000 } } },
    { tool: "confirm_inventory_action", input: { kind: "product.create", actionId: UUID_2, operationId: UUID_1, previewHash: HASH, confirmed: true },
      expected: { method: "POST", path: `/api/v1/inventory/actions/${UUID_2}/confirm`, body: { operationId: UUID_1, previewHash: HASH, confirmed: true }, options: { timeoutMs: 30_000 } } },
  ];

  for (const { tool, mode = "tenant", input, expected } of cases) {
    it(`${tool}: ${expected.method} ${expected.path}`, async () => {
      const { run, calls } = connect(mode);

      const result = await run(tool, input);

      assert.equal(result.isError, undefined);
      assert.deepEqual(calls, [expected]);
    });
  }

  it("repeats the caller's idempotency key on a retried submission, never a new one", async () => {
    const { run, calls } = connect();
    const input = { confirmed: true, requesterCompanyName: "Customer", currencyCode: "EUR", lines: [{ requestedText: "Item", quantity: 2, unitPrice: 25 }], idempotencyKey: "same-submission" };

    await run("confirm_quotation", input);
    await run("confirm_quotation", input);

    assert.deepEqual(calls.map((call) => call.options?.idempotencyKey), ["same-submission", "same-submission"]);
    assert.deepEqual(calls[0], calls[1]);
  });

  it("answers a read-only search with the API result unchanged", async () => {
    const { run } = connect();

    assert.deepEqual((await run("list_companies", { q: "pml" })).structuredContent, { result: { ok: true } });
  });
});

describe("explicit idempotency keys that cannot be generated", () => {
  const CASES: Array<[string, Mode, Record<string, unknown>]> = [
    ["create_direct_trade_record", "tenant", { mode: "historical_completed", supplierCompanyName: "KOVA", purchaseCurrencyCode: "EUR", lines: [{ description: "Cutting tools", quantity: 1, uom: "lot" }] }],
    ["create_sales_order_demand_inquiries", "tenant", { demandGroupId: "g", selections: [{ supplierCompanyId: "s", demandItemIds: ["i"] }] }],
    ["confirm_rfq_participants", "tenant", { confirmed: true, id: "r", expectedVersion: 0, participants: PARTICIPANTS }],
    ["confirm_quotation_participants", "tenant", { confirmed: true, id: "q", revisionId: "r1", revisionNo: 1, baseSnapshotHash: HASH, participants: PARTICIPANTS }],
    ["confirm_quotation_conversion", "tenant", { confirmed: true, id: "q", ...REVISION_PROOF }],
    ["portal_accept_quotation", "portal", { confirmed: true, id: "q", revision: REVISION_PROOF }],
    ["portal_decline_quotation", "portal", { confirmed: true, id: "q", revision: REVISION_PROOF }],
    ["portal_discuss_quotation", "portal", { confirmed: true, id: "q", revision: REVISION_PROOF, message: "hello" }],
  ];

  for (const [name, mode, input] of CASES) {
    it(`${name} refuses a submission without a key and accepts it with one`, () => {
      const { schema } = connect(mode);

      assert.equal(schema(name).safeParse(input).success, false);
      assert.equal(schema(name).safeParse({ ...input, idempotencyKey: "" }).success, false);
      assert.equal(schema(name).safeParse({ ...input, idempotencyKey: "stable-key" }).success, true);
    });
  }
});

describe("input rules of individual tools", () => {
  it("quotations: an RFQ link, when supplied, must be a non-empty single id", () => {
    const { schema } = connect();
    const create = { confirmed: true, requesterCompanyName: "Customer", currencyCode: "EUR", totalAmount: 50 };

    for (const [name, base] of [["list_quotations", {}], ["confirm_quotation", create]] as const) {
      assert.equal(schema(name).safeParse(base).success, true, name);
      for (const linkedRfqId of [null, "", "   ", [], ["rfq-1"], {}, 42]) {
        assert.equal(schema(name).safeParse({ ...base, linkedRfqId }).success, false, `${name} must reject ${JSON.stringify(linkedRfqId)}`);
      }
    }
  });

  it("quotations: a confirmed quotation needs positive price evidence, never an estimate", () => {
    const { schema } = connect();
    const base = { requesterCompanyName: "Customer", linkedRfqId: "rfq-1", currencyCode: "EUR" };
    const line = (unitPrice?: number) => ({ requestedText: "Item", quantity: 1, unitPrice });

    assert.equal(schema("confirm_quotation").safeParse({ ...base, totalAmount: 50 }).success, false, "needs confirmation");
    assert.equal(schema("confirm_quotation").safeParse({ ...base, confirmed: false, totalAmount: 50 }).success, false);
    for (const unitPrice of [undefined, 0, -1]) {
      assert.equal(schema("confirm_quotation").safeParse({ ...base, confirmed: true, lines: [line(unitPrice)] }).success, false, `unit price ${unitPrice}`);
    }
    assert.equal(schema("confirm_quotation").safeParse({ ...base, confirmed: true, totalAmount: 0 }).success, false);
    assert.equal(schema("confirm_quotation").safeParse({ ...base, confirmed: true, totalAmount: 50 }).success, true);
    assert.equal(schema("confirm_quotation").safeParse({ ...base, confirmed: true, lines: [line(10)] }).success, true);
  });

  it("RFQ status: only canonical statuses", () => {
    const { schema } = connect();

    const address = { addressType: 'billing', line1: '10 Example St', line2: 'Suite 2',
      postalCode: '00123', countryCode: 'IL', city: 'Haifa' };
    for (const [tool, input] of [['create_company', { roles: ['supplier'], displayName: 'Example' }],
      ['update_company', { id: 'example' }]] as const) {
      const body = { confirmed: true, ...input, addresses: [address] };
      assert.deepEqual(schema(tool).parse(body), body);
      assert.equal(schema(tool).safeParse({ ...body, addresses: [{ ...address, zip: 12 }] }).success, false);
    }
    assert.equal(schema("update_rfq_status").safeParse({ id: "rfq-1", status: "quoted" }).success, true);
    assert.equal(schema("update_rfq_status").safeParse({ id: "rfq-1", status: "报价" }).success, false);
  });

  it("direct trade: a correction needs a real record id and a trimmed reason", () => {
    const { schema } = connect();

    assert.equal(schema("void_direct_trade_record").safeParse({ id: "not-a-uuid", reason: "Duplicate record" }).success, false);
    assert.deepEqual(schema("void_direct_trade_record").parse({ id: UUID_3, reason: "  Duplicate record  " }), { id: UUID_3, reason: "Duplicate record" });
    for (const name of ["void_direct_trade_record", "restore_direct_trade_record"]) {
      for (const reason of ["", "   ", " abcd ", "x".repeat(1001)]) {
        assert.equal(schema(name).safeParse({ id: UUID_3, reason }).success, false, `${name}: ${JSON.stringify(reason.slice(0, 8))}`);
      }
      assert.equal(schema(name).safeParse({ id: UUID_3, reason: "abcde" }).success, true, name);
    }
  });

  it("demand inquiries: at least one supplier selection", () => {
    const { schema } = connect();
    const input = { demandGroupId: "g", idempotencyKey: "k" };

    assert.equal(schema("create_sales_order_demand_inquiries").safeParse({ ...input, selections: [] }).success, false);
    assert.equal(schema("create_sales_order_demand_inquiries").safeParse({ ...input, selections: [{ supplierCompanyId: "s", demandItemIds: [] }] }).success, false);
  });

  it("extraction run: confirmation, strict flags, ids, and refresh only with generation and source hash together", () => {
    const { schema } = connect();
    const run = (body: Record<string, unknown>) => schema("inbox_extraction_run").safeParse(body).success;
    const refresh = { mode: "refresh_sources", expectedGeneration: 1, expectedSourceHash: HASH };
    const ids = THREAD;

    assert.equal(run({ ...ids, confirmed: true }), true);
    assert.equal(run({ ...ids, confirmed: true, rerank: false }), true);
    assert.equal(run({ ...ids, confirmed: true, ...refresh, expectedGeneration: Number.MAX_SAFE_INTEGER }), true);
    for (const body of [ids, { ...ids, confirmed: false }, { ...ids, confirmed: true, threadId: " " },
      ...["true", 1, null].map((rerank) => ({ ...ids, confirmed: true, rerank })),
      { ...ids, confirmed: true, mode: "refresh_sources" }, { ...ids, confirmed: true, expectedGeneration: 1 },
      { ...ids, confirmed: true, ...refresh, expectedGeneration: -1 }, { ...ids, confirmed: true, ...refresh, expectedGeneration: 0.5 },
      { ...ids, confirmed: true, ...refresh, expectedGeneration: Number.MAX_SAFE_INTEGER + 1 },
      { ...ids, confirmed: true, ...refresh, expectedSourceHash: HASH.toUpperCase() },
      { ...ids, confirmed: true, extra: true },
    ]) assert.equal(run(body), false, JSON.stringify(body));
    assert.equal(schema("inbox_extraction_get").safeParse({ ...ids, messageId: "" }).success, false);
  });

  it("email matching policy: complete typed policy, Unicode bounds, normalization left to the server", () => {
    const { schema } = connect();
    const body = { confirmed: true, expectedPolicyHash: HASH, confidenceThreshold: 0.8, falseSkuPatterns: [] as unknown };
    const valid = { ...body, falseSkuPatterns: ["😀".repeat(160), " Mixed CASE "] };

    assert.deepEqual(schema("email_extraction_settings_update").parse(valid), valid);
    for (const invalid of [{ ...body, confirmed: undefined }, { ...body, expectedPolicyHash: "bad" },
      ...[NaN, Infinity, -0.1, 1.1, "0.8"].map((confidenceThreshold) => ({ ...body, confidenceThreshold })),
      { ...body, falseSkuPatterns: undefined }, { ...body, falseSkuPatterns: [" "] },
      { ...body, falseSkuPatterns: ["😀".repeat(161)] }, { ...body, falseSkuPatterns: Array(51).fill("x") },
      { ...body, extra: true },
    ]) assert.equal(schema("email_extraction_settings_update").safeParse(invalid).success, false, JSON.stringify(invalid));
  });

  it("email review: every bound of a review command is enforced and no server-owned field is accepted", () => {
    const { schema } = connect();
    const update = schema("inbox_extraction_review_update");
    const withChange = (change: Record<string, unknown>) => ({ ...THREAD, confirmed: true, reviewCommand: { ...REVIEW_COMMAND, ...change } });

    assert.equal(update.safeParse(withChange({})).success, true);
    for (const change of [{ expectedRevision: -1 }, { expectedGeneration: 2147483647 }, { expectedSourceHash: "A".repeat(64) }, { operationId: "bad" },
      { expectedItemRevision: 0.5 }, { extra: true }, { actorId: UUID_2 }, { facts: { quantity: 2 } }, { facts: { quantity: "1.00001" } },
      { facts: { unitPrice: "1000000000000" } }, { facts: { currencyCode: "usd" } }, { action: "reject", reason: undefined },
      { productChoice: { kind: "catalog", productId: UUID_2 } }]) {
      assert.equal(update.safeParse(withChange(change)).success, false, JSON.stringify(change));
    }
  });

  it("email review: item, counterparty and proposal commands are declared, with their required fields", () => {
    const { schema } = connect();
    const update = schema("inbox_extraction_review_update");
    const { operationId, expectedGeneration, expectedSourceHash, expectedRevision } = REVIEW_COMMAND;
    const base = { operationId, expectedGeneration, expectedSourceHash, expectedRevision };
    const product = { kind: "product", value: { name: "Proposed only", sku: null, mpn: null, brand: null, description: null, unit: null } };
    const company = { kind: "company", value: { displayName: "Proposed sender", senderEmail: null, senderDomain: null } };
    const create = { ...base, command: "proposal", action: "create", itemId: UUID_2, expectedTargetRevision: 0, payload: product };
    const edit = { ...base, command: "proposal", action: "edit", proposalId: UUID_2, expectedProposalRevision: 0, expectedTargetRevision: 0, payload: product };
    const accepted = (command: unknown) => update.safeParse({ ...THREAD, confirmed: true, reviewCommand: command }).success;

    for (const command of [REVIEW_COMMAND,
      ...["reject", "reopen"].map((action) => ({ ...base, command: "item", action, itemId: UUID_2, expectedItemRevision: 0, reason: "explicit decision" })),
      { ...base, command: "counterparty", expectedCounterpartyRevision: 0, expectedSenderHash: "b".repeat(64), choice: { kind: "company", companyId: UUID_2, contactId: null, selection: "manual" } },
      create, { ...create, itemId: null, expectedSenderHash: "b".repeat(64), payload: company }, edit,
      { ...base, command: "proposal", action: "withdraw", proposalId: UUID_2, expectedProposalRevision: 0, expectedTargetRevision: 0, reason: "withdraw proposal" },
    ]) assert.equal(accepted(command), true, JSON.stringify(command));
    for (const command of [{ ...create, itemId: null }, { ...create, payload: company }, { ...edit, expectedProposalRevision: undefined }]) {
      assert.equal(accepted(command), false, JSON.stringify(command));
    }
  });

  it("email review reading: bounded paging selectors only", () => {
    const { schema } = connect();

    for (const query of [{ limit: 0 }, { limit: 101 }, { generation: -1 }, { beforeRevision: 0.5 }, { beforeGeneration: 2147483647 }, { operationId: "bad" }, { extra: true }]) {
      assert.equal(schema("inbox_extraction_review_get").safeParse({ ...THREAD, ...query }).success, false, JSON.stringify(query));
    }
  });

  it("reviewed email actions: strict action payload, exact price format, exactly one lookup selector", () => {
    const { schema } = connect();
    const action = { operationId: UUID_1, reviewId: UUID_1, kind: "supplier_price.update", expectedGeneration: 1, expectedSourceHash: HASH, expectedOriginalHash: "b".repeat(64),
      expectedReviewRevision: 0, expectedCounterpartyRevision: 0, items: [{ originalItemId: UUID_1, expectedRevision: 0 }],
      target: { id: UUID_1, updatedAt: "2026-10-23T00:00:00.000Z", lastKnownPrice: null, currencyCode: null },
      operatorInput: { priceRole: "supplier_purchase", reason: "Explicit reviewed cost" } };
    const prepare = (body: Record<string, unknown>) => schema("inbox_extraction_action_prepare").safeParse({ ...THREAD, ...body }).success;

    assert.equal(prepare({ confirmed: true, action }), true);
    for (const lastKnownPrice of [12, "1e3", "1000000000000", "1.0000001"]) {
      assert.equal(prepare({ confirmed: true, action: { ...action, target: { ...action.target, lastKnownPrice } } }), false, String(lastKnownPrice));
    }
    assert.equal(prepare({ action }), false);
    assert.equal(prepare({ confirmed: true, action: { ...action, extra: true } }), false);
    for (const selector of [{}, { actionId: UUID_1, operationId: UUID_1 }, { operationId: "bad" }]) {
      assert.equal(schema("inbox_extraction_action_get").safeParse({ ...THREAD, selector }).success, false, JSON.stringify(selector));
    }
  });
});

describe("what a tool reports when the API refuses", () => {
  const REFUSALS: Array<[string, Mode, Record<string, unknown>, number, Record<string, unknown>]> = [
    ["approve_quotation", "tenant", { id: "quotation-1", revisionId: "revision-1", revisionNo: 1 }, 403, { code: "FORBIDDEN", missingPermissions: ["quotation.approve"] }],
    ["create_sales_order_demand_inquiries", "tenant", { demandGroupId: "g", selections: [{ supplierCompanyId: "s", demandItemIds: ["i"] }], idempotencyKey: "k" }, 403,
      { code: "MISSING_PERMISSION", missingPermissions: ["purchase_order.write"] }],
    ["get_sales_order_demand_eligible_suppliers", "tenant", { demandGroupId: "foreign-demand-group" }, 404, { statusCode: 404, message: "Demand group not found" }],
    ["confirm_quotation", "tenant", { confirmed: true, requesterCompanyName: "Customer", linkedRfqId: "rfq-1", currencyCode: "EUR", idempotencyKey: "unpriced" }, 400,
      { code: "QUOTATION_EXPLICIT_PRICE_REQUIRED", message: "Explicit price required" }],
    ["inbox_extraction_run", "tenant", { ...THREAD, confirmed: true }, 403, { code: "SYNTHETIC_FAILURE", message: "explicit refusal" }],
    ["inbox_extraction_run", "tenant", { ...THREAD, confirmed: true }, 409, { code: "SYNTHETIC_FAILURE", message: "explicit refusal" }],
    ["inbox_extraction_run", "tenant", { ...THREAD, confirmed: true }, 503, { code: "SYNTHETIC_FAILURE", message: "explicit refusal" }],
    ["inbox_extraction_review_update", "tenant", { ...THREAD, confirmed: true, reviewCommand: REVIEW_COMMAND }, 403, { code: "EMAIL_REVIEW_FAILURE", operationId: UUID_1 }],
    ["inbox_extraction_review_update", "tenant", { ...THREAD, confirmed: true, reviewCommand: REVIEW_COMMAND }, 409, { code: "EMAIL_REVIEW_FAILURE", operationId: UUID_1 }],
    ["inbox_extraction_review_update", "tenant", { ...THREAD, confirmed: true, reviewCommand: REVIEW_COMMAND }, 503, { code: "EMAIL_REVIEW_FAILURE", operationId: UUID_1 }],
    ["prepare_inventory_action", "tenant", { command: PRODUCT_CREATE }, 403, { code: "MISSING_PERMISSION" }],
    ["inbox_extraction_action_confirm", "tenant", { threadId: "t", messageId: "m", confirmation: ACTION_CONFIRMATION }, 409, { code: "STALE_PREVIEW" }],
    ["portal_accept_quotation", "portal", { confirmed: true, id: "q", idempotencyKey: "k", revision: REVISION_PROOF }, 409, { code: "REVISION_CHANGED" }],
  ];

  for (const [tool, mode, input, status, payload] of REFUSALS) {
    it(`${tool}: passes HTTP ${status} and the API's own reason to the AI client, after one attempt`, async () => {
      const { run, calls } = connect(mode, new ToplegenApiError("refused", status, payload));

      const result = await run(tool, input);

      assert.equal(calls.length, 1);
      assert.equal(result.isError, true);
      assert.deepEqual(result.structuredContent, { status, error: payload });
    });
  }

  it("reports a transport failure of a plain tool as an error with its message, not as an uncertain write", async () => {
    const { run, calls } = connect("tenant", new TypeError("socket lost"));

    const result = await run("get_balances", {});

    assert.equal(calls.length, 1);
    assert.equal(result.isError, true);
    assert.deepEqual(result.structuredContent, { error: { message: "socket lost" } });
  });
});

describe("a write whose acknowledgement may be lost", () => {
  const LOST = new TypeError("response lost");

  it("email extraction run and policy update: report it once as uncertain, point at the canonical GET, never retry", async () => {
    for (const [tool, input, recoveryTool] of [
      ["inbox_extraction_run", { ...THREAD, confirmed: true }, "inbox_extraction_get"],
      ["email_extraction_settings_update", { confirmed: true, expectedPolicyHash: HASH, confidenceThreshold: 0.8, falseSkuPatterns: [] }, "email_extraction_settings_get"],
    ] as const) {
      const { run, calls } = connect("tenant", LOST);

      const result = await run(tool, input);

      assert.equal(calls.length, 1, tool);
      assert.equal(result.isError, true);
      assert.equal(result.structuredContent?.outcome, "uncertain");
      assert.equal(result.structuredContent?.recovery.tool, recoveryTool);
      assert.equal(result.structuredContent?.recovery.method, "GET");
      assert.match(JSON.stringify(result.structuredContent), /do not.*replay/i);
    }
  });

  it("email review update: keeps the exact command and recovers through the review GET with the same operation id", async () => {
    const { run, calls } = connect("tenant", LOST);

    const result = await run("inbox_extraction_review_update", { ...THREAD, confirmed: true, reviewCommand: REVIEW_COMMAND });

    assert.equal(calls.length, 1);
    assert.equal(result.isError, true);
    assert.equal(result.structuredContent?.outcome, "uncertain");
    assert.deepEqual(result.structuredContent?.reviewCommand, REVIEW_COMMAND);
    assert.deepEqual(result.structuredContent?.recovery, {
      tool: "inbox_extraction_review_get", arguments: { ...THREAD, operationId: UUID_1 }, path: `${THREAD_PATH}/extraction/review`, method: "GET",
    });
    assert.match(JSON.stringify(result.structuredContent), /not_observed/);
  });

  it("email review update: an explicit 503 'unknown' acknowledgement is uncertain too, keeping status, payload and command", async () => {
    const payload = { code: "EMAIL_REVIEW_PERSISTENCE_UNAVAILABLE", operationId: UUID_1, acknowledgement: "unknown", message: "Recover through GET" };
    const { run, calls } = connect("tenant", new ToplegenApiError("unavailable", 503, payload));

    const result = await run("inbox_extraction_review_update", { ...THREAD, confirmed: true, reviewCommand: REVIEW_COMMAND });

    assert.equal(calls.length, 1);
    assert.equal(result.isError, true);
    assert.equal(result.structuredContent?.outcome, "uncertain");
    assert.equal(result.structuredContent?.status, 503);
    assert.deepEqual(result.structuredContent?.error, payload);
    assert.deepEqual(result.structuredContent?.reviewCommand, REVIEW_COMMAND);
    assert.equal(result.structuredContent?.recovery.tool, "inbox_extraction_review_get");
  });

  it("reviewed email action: a lost response or a server error keeps the exact confirmation and recovers by operation id, without replaying", async () => {
    for (const failure of [LOST, new ToplegenApiError("unavailable", 503, { code: "DB_DOWN" })]) {
      const { run, calls } = connect("tenant", failure);
      const address = { threadId: "thread/a", messageId: "message?x" };

      const result = await run("inbox_extraction_action_confirm", { ...address, confirmation: ACTION_CONFIRMATION });

      assert.equal(calls.length, 1);
      assert.equal(result.isError, true);
      assert.equal(result.structuredContent?.outcome, "uncertain");
      assert.deepEqual(result.structuredContent?.command, ACTION_CONFIRMATION);
      assert.deepEqual(result.structuredContent?.recovery, { tool: "inbox_extraction_action_get", arguments: { ...address, selector: { operationId: UUID_1 } }, method: "GET" });
    }
  });

  it("inventory action: a lost confirmation or a server error is uncertain and points at the read-only lookup by action", async () => {
    for (const failure of [LOST, new ToplegenApiError("lost response", 503, {})]) {
      const { run, calls } = connect("tenant", failure);

      const result = await run("confirm_inventory_action", { kind: "product.create", actionId: UUID_2, operationId: UUID_1, previewHash: HASH, confirmed: true });

      assert.equal(calls.length, 1);
      assert.equal(result.isError, true);
      assert.equal(result.structuredContent?.outcome, "uncertain");
      assert.deepEqual(result.structuredContent?.recovery.arguments, { kind: "product.create", operationId: UUID_2, by: "action" });
    }
  });

  it("inventory action: a definite refusal is reported as the refusal, not as uncertain", async () => {
    const { run, calls } = connect("tenant", new ToplegenApiError("denied", 403, { code: "MISSING_PERMISSION" }));

    const result = await run("prepare_inventory_action", { command: PRODUCT_CREATE });

    assert.equal(calls.length, 1);
    assert.equal(result.isError, true);
    assert.notEqual(result.structuredContent?.outcome, "uncertain");
  });

  it("participant and conversion writes: fail once and are never retried by the tool", async () => {
    const { run, calls } = connect("tenant", new ToplegenApiError("lost", 503, {}));

    const result = await run("confirm_quotation_conversion", { confirmed: true, id: "q", idempotencyKey: "one", ...REVISION_PROOF });

    assert.equal(result.isError, true);
    assert.equal(calls.length, 1);
  });
});

describe('direct-trade source-mail input parity', () => {
  it('accepts qualified Gmail ampersand/plus, Graph and IMAP IDs and rejects malformed values before HTTP', async () => {
    await withSdk(async (caller, calls) => {
      const command = { id: UUID_3, expectedUpdatedAt: '2026-12-08T00:00:00.000Z', idempotencyKey: 'source-wire-validation' };
      const gmail = { kind: 'provider', provider: 'gmail', mailbox: 'orders&returns+log@example.test', externalId: '18ba9dd789aa120d' };
      const microsoft = { ...gmail, provider: 'microsoft', externalId: 'AAMkAGI2T__i2_90mAzZYkRklFZujQ1c+Vh5M0-I7jMfsZl4NDL0eA==' };
      const imap = { ...gmail, provider: 'imap', externalId: 'INBOX:4294967295:76' };
      for (const sourceMail of [
        { ...gmail, mailbox: 'orders..log@example.test' }, { ...gmail, externalId: '18abc' },
        { ...microsoft, externalId: 'not an identifier' }, { ...imap, externalId: 'INBOX:4294967296:76' }, { kind: 'inbox' },
      ]) assert.equal((await caller.callTool({ name: 'add_direct_trade_source_mail', arguments: { ...command, sourceMail } })).isError, true);
      assert.equal(calls.length, 0);
      for (const sourceMail of [gmail, microsoft, imap]) {
        assert.notEqual((await caller.callTool({ name: 'add_direct_trade_source_mail', arguments: { ...command, sourceMail } })).isError, true);
      }
      assert.equal(calls.length, 3);
    });
  });
});
