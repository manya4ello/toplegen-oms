import { manualSupplierResponseSchema } from './supplier-response-schema.js';
import { registerCustomerPoTools } from './customer-po-tools.js';
import { registerDocumentArtifactTools } from './document-artifact-tools.js';
import { prepareSchema, lookupSchema, confirmSchema } from "./extraction-actions-schema.js";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import { ToplegenApiError, ToplegenClient } from "./client.js";
import type { ToplegenAuthMode } from "./config.js";
import { fail, ok } from "./tool-result.js";

const SOURCE_UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const SOURCE_MAILBOX = /^([a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*)@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;
const SOURCE_IMAP = /^(?:imap:([a-fA-F0-9-]{36}):)?(INBOX:([1-9]\d{0,9}):([1-9]\d{0,9}))$/;
const inboxSourceId = z.string().trim().regex(SOURCE_UUID);
const directTradeSourceMail = z.union([
  z.strictObject({ kind: z.literal('inbox'), threadId: inboxSourceId, messageId: inboxSourceId.optional() }),
  z.strictObject({ kind: z.literal('inbox'), messageId: inboxSourceId }),
  z.strictObject({
    kind: z.literal('provider'), provider: z.enum(['gmail', 'microsoft', 'imap']),
    mailbox: z.string().trim().max(254).refine(mailbox => {
      const address = SOURCE_MAILBOX.exec(mailbox);
      return Boolean(address && address[1]!.length <= 64);
    }, 'Enter the full mailbox email address.').transform(mailbox => mailbox.toLowerCase()),
    externalId: z.string().trim().min(1).max(512).describe('Gmail 16 hex characters, Microsoft Graph message ID, or IMAP INBOX:UIDVALIDITY:UID (full connector-qualified ID also accepted).'),
  }),
]).superRefine((source, context) => {
  if (source.kind === 'inbox') return;
  let valid: boolean;
  if (source.provider === 'gmail') valid = /^[a-f0-9]{16}$/i.test(source.externalId);
  else if (source.provider === 'microsoft') valid = /^[A-Za-z0-9+/_-]{16,510}={0,2}$/.test(source.externalId);
  else {
    const parts = SOURCE_IMAP.exec(source.externalId);
    valid = Boolean(parts && (!parts[1] || SOURCE_UUID.test(parts[1])) && Number(parts[3]) <= 4294967295 && Number(parts[4]) <= 4294967295);
  }
  if (!valid) context.addIssue({ code: 'custom', path: ['externalId'], message: 'Enter the qualified message ID for the selected provider.' });
});

const companyAddresses = z.array(z.strictObject({
  addressType: z.string().trim().min(1), line1: z.string().trim().min(1),
  line2: z.string().optional(), city: z.string().trim().min(1),
  postalCode: z.string().optional(), countryCode: z.string().trim().min(1),
})).describe('Full address list. On update, omission preserves the list and an empty array clears it.');

const qualityText = z.string().trim().min(1).max(4000);
const qualityStart = z.object({
  action: z.literal("start"),
  sourceKind: z.enum(["claim", "inventory_movement", "support_ticket", "audit", "software_defect"]),
  reference: z.string().trim().min(1).max(500), containment: qualityText, customerImpact: qualityText,
});
const qualityRevision = z.number().int().positive();
const qualityDecision = z.discriminatedUnion("action", [
  qualityStart,
  z.object({ action: z.literal("not_required"), revision: qualityRevision, rationale: qualityText, sourceReviewed: z.boolean().optional() }),
  z.object({ action: z.literal("plan"), revision: qualityRevision, cause: qualityText, similarCases: qualityText,
    measure: qualityText, criterion: qualityText, dueDate: z.string().min(1) }),
  z.object({ action: z.literal("verify"), revision: qualityRevision, outcome: z.enum(["effective", "ineffective", "insufficient"]),
    observation: qualityText, nextDueDate: z.string().optional(), sourceReviewed: z.boolean().optional() }),
]);

export function registerToplegenTools(
  server: McpServer,
  client: ToplegenClient,
  authMode: ToplegenAuthMode,
): void {
  if (authMode === "portal") {
    registerPortalTools(server, client);
    return;
  }
  registerTenantTools(server, client);
}

function registerTenantTools(server: McpServer, client: ToplegenClient): void {
  server.registerTool("record_manual_supplier_response", {
    title: "Record a manual supplier response",
    description: "After explicit confirmation, capture attested supplier terms for an existing inquiry and create a review task. Specify the supplier's own quantity pricing method and decimal strings. Retain the same idempotency key and payload for deliberate replay. This records a draft and does not award or send an order.",
    inputSchema: z.strictObject({ confirmed: z.literal(true), inquiryId: z.uuid(), idempotencyKey: z.string().trim().min(1).max(160), response: manualSupplierResponseSchema }),
  }, async ({ inquiryId, idempotencyKey, response }) => call(() =>
    client.post(`/api/v1/supplier-inquiries/${inquiryId}/manual-responses`, response, { idempotencyKey })));
  server.registerTool("list_currencies", {
    title: "List currencies",
    description: "Read the full currency directory configured for this Toplegen installation using a staff account with dashboard.read. Returns each currency's code, name and symbol.",
    inputSchema: z.strictObject({}),
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async () => call(() => client.get("/api/v1/reference-data/currencies")));

  server.registerTool("trade_analytics", {
    title: "Analyse sales or purchases",
    description: "Read grouped trade or its supporting document lines, using historical ILS rates. Buying data requires a permitted human token. Missing amounts, currencies and rates are reported separately. Fact rows include the actual ILS rate, rate date, source and basis. Sales without a source date are counted by the record's UTC creation day on the commitment basis and marked as undated.",
    inputSchema: z.strictObject({
      side: z.enum(["sales", "purchases"]), from: z.string().date().optional(), to: z.string().date().optional(),
      basis: z.enum(["commitment", "invoices"]).optional(), by: z.enum(["company","month","product","brand","category","manager","country","currency"]).optional(),
      productKey:z.string().optional(), compare: z.enum(["period","year"]).optional(), rank: z.literal("others").optional(), view: z.enum(["summary","facts","dashboard","profile"]).optional(), companyId: z.string().uuid().optional(), group: z.string().optional(),
      coverage: z.enum(["missing_rate", "missing_currency", "missing_amount"]).optional(),
      amountIssue: z.enum(["missing_trd_price", "missing_quantity", "missing_line_amount", "missing_document_amount"]).optional(),
      q: z.string().optional(), limit: z.number().int().min(1).max(500).optional(), offset: z.number().int().min(0).optional(),
    }),
  }, async ({side,...query}) => call(() => client.get(`/api/v1/analytics/trade/${side}`, {query})));
  const meetingPeriod = {
    period: z.enum(["week", "month", "quarter", "year"]).default("week"),
    anchor: z.string().date().optional(),
    includeUat: z.boolean().optional(),
  };
  server.registerTool("get_meeting_report", {
    title: "Read the meeting report",
    description: "Read the selected Jerusalem calendar period and the preceding period. Returns original-currency and ILS totals, data gaps, and source availability. Excludes UAT by default. Requires a permitted employee token.",
    annotations: { readOnlyHint: true },
    inputSchema: z.strictObject(meetingPeriod),
  }, async query => call(() => client.get("/api/v1/analytics/meeting", { query })));
  server.registerTool("list_meeting_report_rows", {
    title: "Read meeting report source records",
    description: "Read authorized source rows for the selected period, comparison or undated section. Optionally choose a funnel stage or filter missing dates, amounts, currencies, rates or review flags. Use the same period, anchor and includeUat as the meeting report.",
    annotations: { readOnlyHint: true },
    inputSchema: z.strictObject({
      ...meetingPeriod,
      section: z.enum(["shipments", "purchases", "funnel", "tradeReceipts", "invoices", "receipts"]),
      comparison: z.enum(["current", "previous", "unallocated"]),
      stage: z.enum(["rfq", "quote", "order"]).optional(),
      issue: z.enum(["missing_date", "missing_amount", "missing_currency", "missing_rate", "review"]).optional(),
      offset: z.number().int().nonnegative().optional(),
      limit: z.number().int().min(1).max(200).optional(),
    }),
  }, async query => call(() => client.get("/api/v1/analytics/meeting/rows", { query })));
  registerDocumentArtifactTools(server, client);
  registerCustomerPoTools(server, client);
  registerInventoryTools(server, client);
  registerParticipantTools(server, client);
  server.registerTool(
    "list_user_credentials",
    {
      title: "List employee credentials",
      description: "List safe PAT and MCP connection metadata for another human employee. Requires a current human administrator with users.manage; service, AI and portal identities are refused by the API. Does not return credential secrets.",
      inputSchema: z.strictObject({ userId: z.string().uuid() }),
    },
    async ({ userId }) => call(() => client.get(`/users/${encodeURIComponent(userId)}/credentials`)),
  );
  server.registerTool(
    "revoke_user_credential",
    {
      title: "Revoke employee credential",
      description: "Revoke one exact PAT or MCP connection of another human employee only after explicit user confirmation. Read list_user_credentials first. Requires a current human administrator with users.manage; service, AI and portal identities are refused by the API. Attempts one DELETE without automatic retries. After uncertain acknowledgement read the credential list before another intentional call; missing, repeated or wrong-owner credentials return the API's 404.",
      inputSchema: z.strictObject({
        userId: z.string().uuid(),
        credentialId: z.string().uuid(),
        kind: z.enum(["personal-tokens", "mcp-connections"]),
        confirmed: z.literal(true),
      }),
    },
    async ({ userId, credentialId, kind }) => call(() => client.delete(
      `/users/${encodeURIComponent(userId)}/credentials/${kind}/${encodeURIComponent(credentialId)}`,
    )),
  );
  const id = z.string().refine((value) => value.trim().length > 0, "ID must be nonempty");
  const hash = z.string().regex(/^[a-f0-9]{64}$/);
  const extractionPath = (threadId: string, messageId: string) =>
    `/api/v1/inbox/${encodeURIComponent(threadId)}/messages/${encodeURIComponent(messageId)}/extraction`;
  const actionsPath = (threadId: string, messageId: string) => `${extractionPath(threadId, messageId)}/actions`;
  const actionWrite = async (path: string, command: { operationId: string }, threadId: string, messageId: string) => {
    try { return ok(await client.post(path, command)); }
    catch (error) {
      const httpError = error instanceof ToplegenApiError ? error : null;
      if (httpError && httpError.status < 500) return fail(httpError);
      const payload = { outcome: "uncertain", acknowledgement: "unknown", operationId: command.operationId,
        command, ...(httpError ? { status: httpError.status, error: httpError.payload } : {}),
        recovery: { tool: "inbox_extraction_action_get", arguments: { threadId, messageId, selector: { operationId: command.operationId } }, method: "GET" },
        message: "Retain the exact operation UUID and payload. Read canonical GET; not_observed does not prove rollback. Never retry automatically." };
      return { ...ok(payload), structuredContent: payload, isError: true };
    }
  };
  server.registerTool("inbox_extraction_action_prepare", {
    title: "Prepare one reviewed email action",
    description: "Explicit intent only. Prepare one of nine native actions without applying it. Read current review and exact native target first. Retain operationId and exact action payload before calling; preview is separate from confirm. Current actor/mailbox/CRM/action/pricing permissions apply. No extraction or provider calls. After uncertain acknowledgement use action_get, never retry automatically.",
    inputSchema: z.strictObject({ threadId: id, messageId: id, confirmed: z.literal(true), action: prepareSchema }),
  }, async ({ threadId, messageId, action }) => actionWrite(`${actionsPath(threadId, messageId)}/prepare`, action, threadId, messageId));
  server.registerTool("inbox_extraction_action_get", {
    title: "Recover a reviewed email action",
    description: "Read by exactly one actionId or operationId under current authority. May return withheld, expired or not_observed; not_observed is not proof of rollback. No writes or automatic retries.",
    inputSchema: z.strictObject({ threadId: id, messageId: id, selector: lookupSchema }),
  }, async ({ threadId, messageId, selector }) => call(() => client.get(actionsPath(threadId, messageId), { query: selector })));
  server.registerTool("inbox_extraction_action_confirm", {
    title: "Confirm the exact reviewed action preview",
    description: "Only after the user reviewed the prepared effects and explicitly approved them. Requires confirmation.confirmed:true and exact preparedHash; retain a fresh operation UUID and exact confirmation before submitting. Applies native writes with durable receipt. No extraction/provider calls. On unknown acknowledgement GET that operation; never retry automatically. Explicit replay must keep the exact UUID/payload.",
    inputSchema: z.strictObject({ threadId: id, messageId: id, confirmation: confirmSchema }),
  }, async ({ threadId, messageId, confirmation }) => actionWrite(`${actionsPath(threadId, messageId)}/confirm`, confirmation, threadId, messageId));
  server.registerTool(
    "inbox_extraction_get",
    {
      title: "Read email extraction proposals",
      description: "Read the canonical saved extraction, source generation and currently authorized product/sender suggestions. Read-only; no paid AI work and no selection or entity mutation. Requires inbox.read and products.read.",
      inputSchema: z.strictObject({ threadId: id, messageId: id }),
    },
    async ({ threadId, messageId }) => call(() => client.get(extractionPath(threadId, messageId))),
  );
  server.registerTool(
    "inbox_extraction_run",
    {
      title: "Run advisory email extraction",
      description: "Only after explicit user confirmation, extract proposals from one incoming email. May incur extraction/OCR AI cost; rerank=true explicitly permits one additional paid candidate-ranking request. Omitted rerank does not enable it. Completed unchanged POST reuses saved IDs without paid work, even with rerank=true. A deliberate whole-message refresh requires mode=refresh_sources plus the observed expectedGeneration and expectedSourceHash. No candidates are selected or entities created. Requires inbox.write, ai.use and products.read. On conflict or uncertain acknowledgement call inbox_extraction_get; do not replay this write or automatically refresh.",
      inputSchema: z.strictObject({
        confirmed: z.literal(true), threadId: id, messageId: id,
        rerank: z.boolean().optional(),
        mode: z.literal("refresh_sources").optional(),
        expectedGeneration: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
        expectedSourceHash: hash.optional(),
      }).superRefine((input, context) => {
        if (input.mode === "refresh_sources"
          ? input.expectedGeneration === undefined || input.expectedSourceHash === undefined
          : input.expectedGeneration !== undefined || input.expectedSourceHash !== undefined) {
          context.addIssue({ code: "custom", message: "Refresh requires mode, expectedGeneration and expectedSourceHash together" });
        }
      }),
    },
    async ({ confirmed: _confirmed, threadId, messageId, ...body }) =>
      extractionWrite(() => client.post(extractionPath(threadId, messageId), body), {
        tool: "inbox_extraction_get", arguments: { threadId, messageId },
        path: extractionPath(threadId, messageId),
      }),
  );
  const reviewRevision = z.number().int().min(0).max(2147483646);
  server.registerTool(
    "inbox_extraction_review_get",
    {
      title: "Read saved email review evidence",
      description: "Read the same durable generation, original facts, reviewed items/proposals, projected history, quality counts and optional operation receipt as Inbox. Requires inbox.read and products.read plus current mailbox access. Current companies.read/CRM visibility governs sender sections. No ai.use, extraction, provider call or business mutation. Use beforeGeneration/beforeRevision with returned cursors; limit defaults to20/max100. After an uncertain update supply its exact operationId. not_observed does not prove rollback.",
      inputSchema: z.strictObject({
        threadId: id, messageId: id,
        generation: reviewRevision.optional(), beforeRevision: reviewRevision.optional(),
        beforeGeneration: reviewRevision.optional(), limit: z.number().int().min(1).max(100).optional(),
        operationId: z.string().uuid().optional(),
      }),
    },
    async ({ threadId, messageId, ...query }) => call(() => client.get(`${extractionPath(threadId, messageId)}/review`, { query })),
  );
  server.registerTool(
    "inbox_extraction_review_update",
    {
      title: "Save one explicit email review decision",
      description: "Only after explicit user confirmation save one bounded item correction/selection/reject/reopen, counterparty decision or Product/Company proposal. This durably appends actor/time/history/audit; proposals create no canonical/business records. Requires inbox.read, products.read, inbox.write and current mailbox access, without ai.use. Counterparty/company proposals additionally require companies.read/current visibility and expectedSenderHash. Read current review first and supply exact source/generation/target revisions. Generate operationId once per intended command and retain the exact UUID and payload. Reject/reopen/withdraw and unique suggestion overrides require reason. One write attempt; on conflict,503 or uncertain acknowledgement use inbox_extraction_review_get with operationId. not_observed is not proof of rollback; any deliberate replay must use the same operation UUID and payload. Never start extraction or retry automatically.",
      inputSchema: z.strictObject({ confirmed: z.literal(true), threadId: id, messageId: id, reviewCommand: reviewCommandSchema() }),
    },
    async ({ confirmed: _confirmed, threadId, messageId, reviewCommand }) => {
      const path = `${extractionPath(threadId, messageId)}/review`;
      try {
        return ok(await client.post(path, reviewCommand));
      } catch (error) {
        const httpError = error instanceof ToplegenApiError ? error : null;
        const unknownAcknowledgement = httpError?.status === 503 && httpError.payload !== null
          && typeof httpError.payload === "object" && "acknowledgement" in httpError.payload
          && httpError.payload.acknowledgement === "unknown";
        if (httpError && !unknownAcknowledgement) return fail(httpError);
        const payload = {
          outcome: "uncertain",
          operationId: reviewCommand.operationId,
          reviewCommand,
          ...(httpError ? { status: httpError.status } : {}),
          error: httpError?.payload ?? { code: "WRITE_ACKNOWLEDGEMENT_UNKNOWN", message: "Read canonical GET with operationId. not_observed does not prove rollback. Do not retry automatically; any deliberate replay must retain the same operation UUID and payload." },
          recovery: { tool: "inbox_extraction_review_get", arguments: { threadId, messageId, operationId: reviewCommand.operationId }, path, method: "GET" },
        };
        return { ...ok(payload), structuredContent: payload, isError: true };
      }
    },
  );
  server.registerTool(
    "email_extraction_settings_get",
    {
      title: "Read email matching policy",
      description: "Read the tenant's typed confidence threshold, literal false-SKU patterns and current policy hash. No paid work. Requires settings.read.",
      inputSchema: z.strictObject({}),
    },
    async () => call(() => client.get("/api/v1/settings/email-extraction")),
  );
  server.registerTool(
    "email_extraction_settings_update",
    {
      title: "Replace email matching policy",
      description: "Replace the complete tenant confidence threshold and literal false-SKU pattern list only after explicit user confirmation. Read the current policy first and supply expectedPolicyHash for compare-and-swap. Patterns are literals, never regex. Does not rerun extraction or incur AI cost; applies to future explicit runs. Requires settings.manage. On conflict or uncertain acknowledgement call email_extraction_settings_get and preserve the intended draft; do not replay PATCH or overwrite blindly.",
      inputSchema: z.strictObject({
        confirmed: z.literal(true), expectedPolicyHash: hash,
        confidenceThreshold: z.number().finite().min(0).max(1),
        falseSkuPatterns: z.array(z.string().superRefine((value, context) => {
          const length = Array.from(value.normalize("NFC").trim().toLowerCase().normalize("NFC")).length;
          if (length < 1 || length > 160) context.addIssue({ code: "custom", message: "Literal must contain 1–160 normalized Unicode code points" });
        })).max(50).superRefine((patterns, context) => {
          const total = patterns.reduce((sum, value) => sum + Array.from(value.normalize("NFC").trim().toLowerCase().normalize("NFC")).length, 0);
          if (total > 8_000) context.addIssue({ code: "custom", message: "Literal patterns exceed 8000 Unicode code points" });
        }),
      }),
    },
    async ({ confirmed: _confirmed, ...body }) => extractionWrite(
      () => client.patch("/api/v1/settings/email-extraction", body),
      { tool: "email_extraction_settings_get", arguments: {}, path: "/api/v1/settings/email-extraction" },
    ),
  );
  server.registerTool(
    "inbox_list",
    {
      title: "List Inbox work",
      description:
        "List Inbox items visible to the connected Toplegen user. Use this before opening or changing an item. Requires inbox.read.",
      inputSchema: {
        q: z.string().optional(),
        status: z.string().optional(),
        source: z.string().optional(),
        limit: z.number().int().min(1).max(100).optional(),
        offset: z.number().int().min(0).optional(),
      },
    },
    async (input) => call(() => client.get("/api/v1/inbox", { query: input })),
  );

  server.registerTool(
    "inbox_get",
    {
      title: "Get Inbox item",
      description:
        "Read one Inbox item, its messages, attachments, linked work, and current version. Requires inbox.read.",
      inputSchema: { threadId: z.string().min(1) },
    },
    async ({ threadId }) =>
      call(() => client.get(`/api/v1/inbox/${encodeURIComponent(threadId)}`)),
  );

  server.registerTool(
    "inbox_set_outcome",
    {
      title: "Set Inbox outcome",
      description:
        "Mark an Inbox item as requiring no business action only after explicit user confirmation. This changes Toplegen only and never changes the source mailbox. Protected human or business work is refused. Requires inbox.write.",
      inputSchema: {
        confirmed: z.literal(true),
        threadId: z.string().min(1),
        outcome: z.literal("no_action_required"),
        expectedVersion: z.string().datetime(),
        reasonCode: z.string().max(120).optional(),
        reason: z.string().max(500).optional(),
        idempotencyKey: z.string().max(160).optional(),
      },
    },
    async ({ confirmed: _confirmed, threadId, idempotencyKey, ...body }) =>
      call(() =>
        client.post(`/api/v1/inbox/${encodeURIComponent(threadId)}/outcome`, body, {
          idempotencyKey:
            idempotencyKey ?? client.makeIdempotencyKey("inbox-outcome"),
        }),
      ),
  );

  server.registerTool(
    "list_companies",
    {
      title: "List companies",
      description: "List companies visible to the Toplegen tenant user.",
      inputSchema: {
        q: z.string().optional(),
        roles: z.string().optional(),
        limit: z.number().int().min(1).max(100).optional(),
        offset: z.number().int().min(0).optional(),
      },
    },
    async (input) =>
      call(() => client.get("/api/v1/companies", { query: input })),
  );

  server.registerTool(
    "resolve_company",
    {
      title: "Resolve company",
      description:
        "Resolve a company by name, email, or taxId. Use before mutating from free text.",
      inputSchema: {
        name: z.string().optional(),
        email: z.string().optional(),
        taxId: z.string().optional(),
      },
    },
    async (input) =>
      call(() => client.post("/api/v1/entities/resolve/company", input)),
  );

  server.registerTool(
    "create_company",
    {
      title: "Create company",
      description:
        "Create a customer, supplier, dealer, or other company only after explicit user confirmation. Resolve the company first to avoid duplicates. Requires companies.write and sends Idempotency-Key.",
      inputSchema: {
        confirmed: z.literal(true),
        legalName: z.string().optional(),
        displayName: z.string().optional(),
        countryCode: z.string().max(3).optional(),
        taxId: z.string().optional(),
        manager: z.string().optional(),
        city: z.string().optional(),
        addresses: companyAddresses.optional(),
        notes: z.string().optional(),
        roles: z.array(z.string().min(1)).min(1),
        isActive: z.boolean().optional(),
        creditLimit: z.string().nullable().optional(),
        creditLimitCurrency: z.string().nullable().optional(),
        defaultPaymentTerms: z.string().nullable().optional(),
        defaultIncoterm: z.string().nullable().optional(),
        idempotencyKey: z.string().max(160).optional(),
      },
    },
    async ({ confirmed: _confirmed, idempotencyKey, ...input }) =>
      call(() =>
        client.post("/api/v1/companies", input, {
          idempotencyKey:
            idempotencyKey ?? client.makeIdempotencyKey("company-create"),
        }),
      ),
  );

  server.registerTool(
    "update_company",
    {
      title: "Update company",
      description:
        "Patch only explicitly supplied company fields after explicit user confirmation. Omitted fields stay unchanged. Resolve or list the company first and use its stable id. Requires companies.write and sends Idempotency-Key.",
      inputSchema: {
        confirmed: z.literal(true),
        id: z.string().min(1),
        legalName: z.string().optional(),
        displayName: z.string().optional(),
        countryCode: z.string().max(3).optional(),
        taxId: z.string().optional(),
        manager: z.string().optional(),
        city: z.string().optional(),
        addresses: companyAddresses.optional(),
        notes: z.string().optional(),
        roles: z.array(z.string().min(1)).min(1).optional(),
        isActive: z.boolean().optional(),
        creditLimit: z.string().nullable().optional(),
        creditLimitCurrency: z.string().nullable().optional(),
        defaultPaymentTerms: z.string().nullable().optional(),
        defaultIncoterm: z.string().nullable().optional(),
        idempotencyKey: z.string().max(160).optional(),
      },
    },
    async ({ confirmed: _confirmed, id, idempotencyKey, ...input }) =>
      call(() =>
        client.patch(`/api/v1/companies/${encodeURIComponent(id)}`, input, {
          idempotencyKey:
            idempotencyKey ?? client.makeIdempotencyKey("company-update"),
        }),
      ),
  );

  server.registerTool(
    "list_products",
    {
      title: "List products",
      description: "List products visible to the Toplegen tenant user.",
      inputSchema: {
        q: z.string().optional(),
        limit: z.number().int().min(1).max(100).optional(),
        offset: z.number().int().min(0).optional(),
      },
    },
    async (input) =>
      call(() => client.get("/api/v1/products", { query: input })),
  );

  server.registerTool(
    "resolve_product",
    {
      title: "Resolve product",
      description:
        "Resolve product candidates by query, sku, or manufacturer part number.",
      inputSchema: {
        query: z.string().optional(),
        sku: z.string().optional(),
        manufacturerPartNo: z.string().optional(),
      },
    },
    async (input) =>
      call(() => client.post("/api/v1/entities/resolve/product", input)),
  );

  server.registerTool(
    "list_rfqs",
    {
      title: "List RFQs",
      description: "List RFQs visible to the Toplegen tenant user.",
      inputSchema: {
        q: z.string().optional(),
        status: z.string().optional(),
        companyId: z.string().optional(),
        limit: z.number().int().min(1).max(100).optional(),
        offset: z.number().int().min(0).optional(),
      },
    },
    async (input) => call(() => client.get("/api/v1/rfqs", { query: input })),
  );

  server.registerTool(
    "get_rfq",
    {
      title: "Get RFQ",
      description:
        "Fetch one RFQ workspace visible to the Toplegen tenant user.",
      inputSchema: { id: z.string() },
    },
    async ({ id }) =>
      call(() => client.get(`/api/v1/rfqs/${encodeURIComponent(id)}`)),
  );

  server.registerTool(
    "prepare_rfq",
    {
      title: "Prepare RFQ",
      description:
        "Prepare a free-text RFQ creation plan without side effects. Use this before confirm_rfq.",
      inputSchema: {
        requesterCompanyName: z.string().optional(),
        requesterCompanyId: z.string().optional(),
        requesterContactName: z.string().optional(),
        notes: z.string().optional(),
        lines: z.array(rfqActionLineSchema()).min(1),
      },
    },
    async (input) =>
      call(() => client.post("/api/v1/actions/rfqs/prepare", input)),
  );

  server.registerTool(
    "confirm_rfq",
    {
      title: "Confirm RFQ",
      description:
        "Execute a prepared RFQ creation after explicit user confirmation. Sends Idempotency-Key.",
      inputSchema: {
        confirmed: z.literal(true),
        draftId: z.string().optional(),
        requesterCompanyId: z.string().optional(),
        requesterCompanyName: z.string().optional(),
        requesterContactName: z.string().optional(),
        notes: z.string().optional(),
        idempotencyKey: z.string().optional(),
        lines: z.array(rfqActionLineSchema()).min(1),
      },
    },
    async ({ idempotencyKey, ...input }) =>
      call(() =>
        client.post("/api/v1/actions/rfqs/confirm", input, {
          idempotencyKey:
            idempotencyKey ?? client.makeIdempotencyKey("rfq-confirm"),
        }),
      ),
  );

  server.registerTool(
    "create_rfq",
    {
      title: "Create RFQ",
      description:
        "Create RFQ directly for deterministic clients that already know requesterCompanyId. For free text use prepare_rfq first.",
      inputSchema: {
        requesterCompanyId: z.string(),
        requesterContactName: z.string().optional(),
        responsibleUser: z.string().optional(),
        targetResponseAt: z.string().optional(),
        notes: z.string().optional(),
        idempotencyKey: z.string().optional(),
        lines: z.array(rfqActionLineSchema()).min(1),
      },
    },
    async ({ idempotencyKey, ...input }) =>
      call(() =>
        client.post("/api/v1/rfqs", input, {
          idempotencyKey:
            idempotencyKey ?? client.makeIdempotencyKey("rfq-create"),
        }),
      ),
  );

  server.registerTool(
    "update_rfq_status",
    {
      title: "Update RFQ status",
      description:
        "Update RFQ status using a canonical Toplegen status. Sends Idempotency-Key.",
      inputSchema: {
        id: z.string(),
        status: z.enum([
          "new",
          "under_review",
          "sourcing",
          "in_progress",
          "response_received",
          "response_sent",
          "quoted",
          "waiting_customer",
          "converted",
          "lost",
          "closed",
          "cancelled",
          "unresolved",
        ]),
        notes: z.string().optional(),
        idempotencyKey: z.string().optional(),
      },
    },
    async ({ id, idempotencyKey, ...input }) =>
      call(() =>
        client.patch(`/api/v1/rfqs/${encodeURIComponent(id)}/status`, input, {
          idempotencyKey:
            idempotencyKey ?? client.makeIdempotencyKey("rfq-status"),
        }),
      ),
  );

  server.registerTool(
    "list_my_tasks",
    {
      title: "List my tasks",
      description:
        "List controlled work visible to the connected Toplegen user.",
      inputSchema: {
        includeCompleted: z.boolean().optional(),
      },
    },
    async (input) => call(() => client.get("/api/v1/tasks", { query: input })),
  );

  server.registerTool(
    "get_task",
    {
      title: "Get task",
      description: "Get one controlled task visible to the connected user.",
      inputSchema: { id: z.string().min(1) },
    },
    async ({ id }) =>
      call(() => client.get(`/api/v1/tasks/${encodeURIComponent(id)}`)),
  );

  server.registerTool("create_corrective_action_task", {
    title: "Create a corrective-action task",
    description: "Record the source, immediate correction and customer impact in an assigned task. Use get_task and update_task for subsequent decisions.",
    inputSchema: {
      title: qualityText, assigneeId: z.string().min(1), responsibleRoleCode: z.string().min(1),
      nextAction: qualityText, correctiveAction: qualityStart, dueDate: z.string().optional(),
      idempotencyKey: z.string().max(160).optional(),
    },
  }, async ({ idempotencyKey, ...input }) => call(() => client.post("/api/v1/tasks", input, {
    idempotencyKey: idempotencyKey ?? client.makeIdempotencyKey("task-quality-create"),
  })));

  server.registerTool(
    "update_task",
    {
      title: "Update task",
      description:
        "Update a known task under the connected human identity. AI executor identity fields are intentionally unavailable.",
      inputSchema: {
        id: z.string().min(1),
        correctiveAction: qualityDecision.optional(),
        assigneeId: z.string().optional(),
        status: z
          .enum(["open", "in_progress", "waiting", "done", "canceled"])
          .optional(),
        priority: z.enum(["low", "normal", "high"]).optional(),
        dueDate: z.string().nullable().optional(),
        notes: z.string().nullable().optional(),
        nextAction: z.string().optional(),
        waitingPartyType: z
          .enum(["customer", "supplier", "internal", "system", "other"])
          .nullable()
          .optional(),
        waitingPartyId: z.string().nullable().optional(),
        waitingPartyName: z.string().nullable().optional(),
        waitingReason: z.string().nullable().optional(),
        exceptionReason: z.string().nullable().optional(),
        staleAt: z.string().nullable().optional(),
        idempotencyKey: z.string().max(160).optional(),
      },
    },
    async ({ id, idempotencyKey, ...input }) =>
      call(() =>
        client.patch(`/api/v1/tasks/${encodeURIComponent(id)}`, input, {
          idempotencyKey:
            idempotencyKey ?? client.makeIdempotencyKey("task-update"),
        }),
      ),
  );

  server.registerTool(
    "list_quotations",
    {
      title: "List quotations",
      description: "List quotations visible to the connected user.",
      inputSchema: {
        q: z.string().optional(),
        companyId: z.string().optional(),
        linkedRfqId: z.string().trim().min(1).optional(),
        status: z.string().optional(),
        limit: z.number().int().min(1).max(100).optional(),
        offset: z.number().int().min(0).optional(),
      },
    },
    async (input) =>
      call(() => client.get("/api/v1/quotations", { query: input })),
  );

  server.registerTool(
    "get_quotation",
    {
      title: "Get quotation",
      description: "Get one quotation workspace visible to the connected user.",
      inputSchema: { id: z.string().min(1) },
    },
    async ({ id }) =>
      call(() => client.get(`/api/v1/quotations/${encodeURIComponent(id)}`)),
  );

  server.registerTool(
    "confirm_quotation_from_awarded_rfq",
    {
      title: "Create quotation from awarded RFQ",
      description:
        "Persistent mutation. Call only after the user explicitly confirms quotation creation and the RFQ has a complete awarded supplier pricing basis. Toplegen refuses to estimate or invent a customer price.",
      inputSchema: {
        confirmed: z.literal(true),
        rfqId: z.string().min(1),
        idempotencyKey: z.string().max(160).optional(),
      },
    },
    async ({ rfqId, idempotencyKey }) =>
      call(() =>
        client.post(
          `/api/v1/quotations/from-rfq/${encodeURIComponent(rfqId)}`,
          {},
          {
            idempotencyKey:
              idempotencyKey ?? client.makeIdempotencyKey("quotation-from-rfq"),
          },
        ),
      ),
  );

  server.registerTool(
    "confirm_quotation",
    {
      title: "Create quotation with explicit prices",
      description:
        "Persistent mutation. Call only after explicit user confirmation. Every structured line must contain the customer-facing unitPrice and currency from source evidence; alternatively provide a document-mode totalAmount. Toplegen never estimates missing prices.",
      inputSchema: z.strictObject({
        confirmed: z.literal(true),
        requesterCompanyName: z.string().min(1),
        requesterCompanyId: z.string().optional(),
        linkedRfqId: z.string().trim().min(1).optional(),
        responsibleUser: z.string().optional(),
        currencyCode: z.string().regex(/^[A-Za-z]{3}$/),
        validUntil: z.string().optional(),
        notes: z.string().optional(),
        incoterm: z.string().optional(),
        paymentTerms: z.string().optional(),
        lines: z
          .array(
            z.strictObject({
              requestedText: z.string().min(1),
              quantity: z.number().min(0.000001).max(1_000_000_000).multipleOf(0.000001).nullish(),
              uom: z.string().optional(),
              productName: z.string().nullable().optional(),
              unitPrice: z.number().positive(),
            }),
          )
          .min(1)
          .optional(),
        totalAmount: z.number().positive().optional(),
        idempotencyKey: z.string().max(160).optional(),
      }),
    },
    async ({ confirmed: _confirmed, idempotencyKey, ...body }) =>
      call(() =>
        client.post("/api/v1/quotations", body, {
          idempotencyKey:
            idempotencyKey ?? client.makeIdempotencyKey("quotation-create"),
        }),
      ),
  );

  server.registerTool(
    "request_quotation_approval",
    {
      title: "Request quotation approval",
      description:
        "Request approval for an exact quotation revision and snapshot. Sends Idempotency-Key.",
      inputSchema: quotationApprovalSchema(true),
    },
    async ({ id, idempotencyKey, ...input }) =>
      call(() =>
        client.post(
          `/api/v1/quotations/${encodeURIComponent(id)}/request-approval`,
          input,
          {
            idempotencyKey:
              idempotencyKey ??
              client.makeIdempotencyKey("quotation-request-approval"),
          },
        ),
      ),
  );

  server.registerTool(
    "approve_quotation",
    {
      title: "Approve quotation",
      description:
        "Approve an exact requested quotation revision under the connected user's permissions. Sends Idempotency-Key.",
      inputSchema: quotationApprovalSchema(false),
    },
    async ({ id, idempotencyKey, ...input }) =>
      call(() =>
        client.post(
          `/api/v1/quotations/${encodeURIComponent(id)}/approve`,
          input,
          {
            idempotencyKey:
              idempotencyKey ?? client.makeIdempotencyKey("quotation-approve"),
          },
        ),
      ),
  );

  server.registerTool(
    "reject_quotation_approval",
    {
      title: "Reject quotation approval",
      description:
        "Reject an exact requested quotation revision under the connected user's permissions. Sends Idempotency-Key.",
      inputSchema: quotationApprovalSchema(false),
    },
    async ({ id, idempotencyKey, ...input }) =>
      call(() =>
        client.post(
          `/api/v1/quotations/${encodeURIComponent(id)}/reject-approval`,
          input,
          {
            idempotencyKey:
              idempotencyKey ?? client.makeIdempotencyKey("quotation-reject"),
          },
        ),
      ),
  );

  server.registerTool(
    "list_sales_orders",
    {
      title: "List sales orders",
      description: "List sales orders visible to the connected user.",
      inputSchema: {
        ...operationalListSchema(),
        status: z.string().optional(),
        companyId: z.string().optional(),
      },
    },
    async (input) =>
      call(() => client.get("/api/v1/sales-orders", { query: input })),
  );

  server.registerTool(
    "get_sales_order",
    {
      title: "Get sales order",
      description:
        "Get one sales-order workspace visible to the connected user.",
      inputSchema: { id: z.string().min(1) },
    },
    async ({ id }) =>
      call(() => client.get(`/api/v1/sales-orders/${encodeURIComponent(id)}`)),
  );

  server.registerTool(
    "update_sales_order_notes",
    {
      title: "Update sales order notes",
      description: "Replace internal sales order notes after explicit user confirmation. Read the order with get_sales_order and use its order.notesUpdatedAt version. Requires sales_order.manage and sends Idempotency-Key.",
      inputSchema: {
        confirmed: z.literal(true),
        id: z.string().min(1),
        notes: z.string().max(30_000),
        expectedUpdatedAt: z.string().datetime(),
        idempotencyKey: z.string().max(160).optional(),
      },
    },
    async ({ confirmed: _confirmed, id, idempotencyKey, ...input }) =>
      call(() => client.patch(`/api/v1/sales-orders/${encodeURIComponent(id)}/notes`, input, {
        idempotencyKey: idempotencyKey ?? client.makeIdempotencyKey("sales-order-notes"),
      })),
  );

  server.registerTool(
    "get_sales_order_demand_eligible_suppliers",
    {
      title: "Get eligible suppliers for sales-order demand",
      description:
        "Read the authoritative outstanding demand and eligible suppliers for a known sales-order demand group.",
      inputSchema: { demandGroupId: z.string().min(1) },
    },
    async ({ demandGroupId }) =>
      call(() =>
        client.get(
          `/api/v1/procurement/demand-groups/${encodeURIComponent(demandGroupId)}/eligible-suppliers`,
        ),
      ),
  );

  server.registerTool(
    "create_sales_order_demand_inquiries",
    {
      title: "Create sales-order demand inquiry drafts",
      description:
        "Create idempotent supplier inquiry drafts for selected outstanding sales-order demand. Sends Idempotency-Key.",
      inputSchema: {
        demandGroupId: z.string().min(1),
        selections: z
          .array(
            z.object({
              supplierCompanyId: z.string().min(1),
              demandItemIds: z.array(z.string().min(1)).min(1),
            }),
          )
          .min(1),
        responsibleUser: z.string().optional(),
        deadlineAt: z.string().optional(),
        notes: z.string().optional(),
        idempotencyKey: z.string().min(1).max(160),
      },
    },
    async ({ demandGroupId, idempotencyKey, ...input }) =>
      call(() =>
        client.post(
          `/api/v1/procurement/demand-groups/${encodeURIComponent(demandGroupId)}/inquiries`,
          input,
          { idempotencyKey },
        ),
      ),
  );

  server.registerTool(
    "list_purchase_orders",
    {
      title: "List purchase orders",
      description: "List purchase orders visible to the connected user.",
      inputSchema: operationalListSchema(),
    },
    async (input) =>
      call(() => client.get("/api/v1/purchase-orders", { query: input })),
  );

  server.registerTool(
    "list_direct_trade_records",
    {
      title: "List direct and historical trades",
      description:
        "List evidence-first purchases recorded outside the normal inquiry/offer/award workflow. Search also matches invoice references and carrier tracking numbers.",
      inputSchema: {
        q: z.string().optional(),
        mode: z.enum(["historical_completed", "direct_active"]).optional(),
        includeVoided: z.boolean().optional(),
        limit: z.number().int().min(1).max(100).optional(),
        offset: z.number().int().min(0).optional(),
      },
    },
    async (input) =>
      call(() => client.get("/api/v1/direct-trade-records", { query: input })),
  );

  server.registerTool(
    "correct_direct_trade_buyer_name",
    {
      title: "Correct a Current trade buyer name",
      description: "After user confirmation, correct the free-text name on a Current trade awaiting follow-up with no linked CRM buyer. Read get_direct_trade_record for updatedAt and buyerNameHistory. Requires staff purchase_order.write.",
      inputSchema: {
        confirmed: z.literal(true),
        id: z.string().uuid(),
        customerCompanyName: z.string().trim().min(1).max(300),
        reason: z.string().trim().min(5).max(1000),
        expectedUpdatedAt: z.string().datetime(),
        idempotencyKey: z.string().min(1).max(160),
      },
    },
    async ({ confirmed: _confirmed, id, idempotencyKey, ...input }) =>
      call(() => client.patch(`/api/v1/direct-trade-records/${encodeURIComponent(id)}/buyer-name`, input, { idempotencyKey })),
  );

  server.registerTool(
    "void_direct_trade_record",
    {
      title: "Void an incorrect direct or historical trade",
      description:
        "Correct an erroneous or duplicate evidence record without deleting it. A reason is mandatory. The record, documents, source links, actor, timestamp, and audit trail remain available, while the voided record is excluded from the default working list and operational totals. Use get_direct_trade_record first and never void merely because a trade is old.",
      inputSchema: {
        id: z.string().uuid(),
        reason: z.string().trim().min(5).max(1000),
        idempotencyKey: z.string().min(1).max(160).optional(),
      },
    },
    async ({ id, reason, idempotencyKey }) =>
      call(() =>
        client.patch(
          `/api/v1/direct-trade-records/${encodeURIComponent(id)}/void`,
          { reason },
          {
            idempotencyKey:
              idempotencyKey ?? client.makeIdempotencyKey("direct-trade-void"),
          },
        ),
      ),
  );

  server.registerTool(
    "restore_direct_trade_record",
    {
      title: "Restore a mistakenly voided direct or historical trade",
      description:
        "Return a voided evidence record to the working list when it was voided by mistake. A reason is mandatory and the restore is recorded in the audit trail. The record keeps its original number, so this is the correct repair for a wrongly voided original — never create another copy of the same invoice. Restoring an already-live record succeeds and changes nothing.",
      inputSchema: {
        id: z.string().uuid(),
        reason: z.string().trim().min(5).max(1000),
        idempotencyKey: z.string().min(1).max(160).optional(),
      },
    },
    async ({ id, reason, idempotencyKey }) =>
      call(() =>
        client.patch(
          `/api/v1/direct-trade-records/${encodeURIComponent(id)}/restore`,
          { reason },
          {
            idempotencyKey:
              idempotencyKey ??
              client.makeIdempotencyKey("direct-trade-restore"),
          },
        ),
      ),
  );

  server.registerTool(
    "get_direct_trade_record",
    {
      title: "Get direct or historical trade",
      description:
        "Get one evidence-first trade including purchase and sale facts, lines, carrier, and tracking number.",
      inputSchema: { id: z.string().min(1) },
    },
    async ({ id }) =>
      call(() =>
        client.get(`/api/v1/direct-trade-records/${encodeURIComponent(id)}`),
      ),
  );

  server.registerTool(
    "create_direct_trade_record",
    {
      title: "Record a direct or historical trade",
      description:
        "Record source-backed facts when a purchase did not start in Toplegen. Supply one stable idempotencyKey per intended record and reuse that exact key for every retry; changing it creates a separate record. Use historical_completed for an already finished buy/sell transaction; it records evidence only and does NOT change inventory, balances, tasks, or shipments. Use direct_active for a current direct purchase; it preserves invoice, line, carrier, and tracking facts and flags the record for follow-up without inventing supplier inquiries, offers, or awards. A sale amount, including zero, requires an explicit sale currency even if no sale date appears in the source. Leave saleDate blank in that case. Attach source IDs when available and never omit a known carrier or tracking number.",
      inputSchema: {
        mode: z.enum(["historical_completed", "direct_active"]),
        contractId: z.string().uuid().optional(),
        shipmentIds: z.array(z.string().uuid()).optional(),
        supplierCompanyId: z.string().optional(),
        supplierCompanyName: z.string().optional(),
        customerCompanyId: z.string().optional(),
        customerCompanyName: z.string().optional(),
        purchaseReference: z.string().optional(),
        purchaseDate: z.string().optional(),
        purchaseCurrencyCode: z.string().length(3),
        purchaseGoodsAmount: z.number().nonnegative().optional(),
        purchaseAdditionalCost: z.number().nonnegative().optional(),
        purchaseTotalAmount: z.number().nonnegative().optional(),
        saleReference: z.string().optional(),
        saleDate: z.string().optional(),
        saleCurrencyCode: z.string().regex(/^[a-z]{3}$/i).optional(),
        saleTotalAmount: z.number().nonnegative().optional(),
        incoterm: z.string().optional(),
        carrierName: z.string().optional(),
        trackingRef: z.string().optional(),
        notes: z.string().optional(),
        sourceMail: directTradeSourceMail.optional(),
        sourceThreadId: z.string().optional(),
        sourceMessageId: z.string().optional(),
        sourceActivityId: z.string().optional(),
        idempotencyKey: z.string().min(1).max(160),
        lines: z
          .array(
            z.object({
              productId: z.string().optional(),
              description: z.string().min(1),
              quantity: z.number().positive(),
              uom: z.string().min(1),
              supplierSku: z.string().optional(),
              customerSku: z.string().optional(),
              purchaseUnitPrice: z.number().nonnegative().optional(),
              saleUnitPrice: z.number().nonnegative().optional(),
            }),
          )
          .min(1)
          .max(200),
      },
    },
    async ({ idempotencyKey, ...input }) =>
      call(() =>
        client.post("/api/v1/direct-trade-records", input, {
          idempotencyKey,
        }),
      ),
  );

  const contractPagination = { limit: z.number().int().min(1).max(200).optional(), offset: z.number().int().nonnegative().optional() };
  server.registerTool('list_eligible_trade_contracts', {
    title: 'List eligible framework contracts',
    description: 'Use the CRM supplier or customer UUID from the trade. Follow nextOffset for additional contracts.',
    inputSchema: { supplierCompanyId: z.string().uuid().optional(), customerCompanyId: z.string().uuid().optional(), ...contractPagination },
  }, async input => call(() => client.get('/api/v1/trade-contracts/eligible', { query: input })));

  server.registerTool('list_eligible_contract_shipments', {
    title: 'List shipments eligible for a trade contract',
    description: 'Find shipments supported by the contract party’s source order. Follow nextOffset for additional shipments.',
    inputSchema: { contractId: z.string().uuid(), ...contractPagination },
  }, async ({ contractId, ...query }) => call(() => client.get(`/api/v1/trade-contracts/${contractId}/eligible-shipments`, { query })));

  server.registerTool('list_contract_documents', {
    title: 'List direct trades or shipments linked to a contract',
    description: 'Read the selected register for an existing contract. Follow nextOffset until it is null.',
    inputSchema: { contractId: z.string().uuid(), section: z.enum(['trades', 'shipments']), ...contractPagination },
  }, async ({ contractId, section, ...query }) => call(() => client.get(`/api/v1/trade-contracts/${contractId}/${section}`, { query })));

  server.registerTool('link_direct_trade_contract', {
    title: 'Link a direct trade and its shipments to a framework contract',
    description: 'Read the trade for its exact updatedAt. After user confirmation attach the matching contract and any selected shipment UUIDs. Repeating the same links leaves one association.',
    inputSchema: { id: z.string().uuid(), confirmed: z.literal(true), expectedUpdatedAt: z.string().datetime(),
      contractId: z.string().uuid(), shipmentIds: z.array(z.string().uuid()).optional() },
  }, async ({ id, confirmed: _confirmed, ...input }) => call(() => client.patch(`/api/v1/trade-contracts/trades/${id}/link`, input)));

  server.registerTool('add_direct_trade_source_mail', {
    title: 'Attach source email to a direct trade',
    description: 'Read the trade first and use its exact updatedAt. Attach an Inbox thread/message UUID or a provider-specific Gmail, Microsoft Graph or IMAP message ID qualified with the mailbox address. This stores evidence and does not send mail.',
    inputSchema: z.strictObject({ id: z.string().uuid(), expectedUpdatedAt: z.string().datetime(), sourceMail: directTradeSourceMail, idempotencyKey: z.string().trim().min(1).max(160) }),
  }, async ({ id, idempotencyKey, ...input }) => call(() => client.patch(
    `/api/v1/direct-trade-records/${encodeURIComponent(id)}/source-mail`, input, { idempotencyKey },
  )));

  server.registerTool(
    "get_purchase_order",
    {
      title: "Get purchase order",
      description:
        "Get one purchase-order workspace with permission-based pricing visibility.",
      inputSchema: { id: z.string().min(1) },
    },
    async ({ id }) =>
      call(() =>
        client.get(`/api/v1/purchase-orders/${encodeURIComponent(id)}`),
      ),
  );

  server.registerTool(
    "list_shipments",
    {
      title: "List shipments",
      description:
        "List incoming or outgoing shipments visible to the connected user.",
      inputSchema: {
        q: z.string().optional(),
        direction: z.enum(["incoming", "outgoing"]).optional(),
        companyId: z.string().optional(),
        limit: z.number().int().min(1).max(100).optional(),
        offset: z.number().int().min(0).optional(),
      },
    },
    async (input) =>
      call(() => client.get("/api/v1/shipments", { query: input })),
  );

  server.registerTool(
    "get_shipment",
    {
      title: "Get shipment",
      description: "Get one shipment workspace visible to the connected user.",
      inputSchema: { id: z.string().min(1) },
    },
    async ({ id }) =>
      call(() => client.get(`/api/v1/shipments/${encodeURIComponent(id)}`)),
  );

  server.registerTool(
    "get_balances",
    {
      title: "Get balances",
      description:
        "Get receivable/payable operational balances with unavailable values preserved explicitly.",
      inputSchema: {
        limit: z.number().int().min(1).max(100).optional(),
        offset: z.number().int().min(0).optional(),
      },
    },
    async (input) =>
      call(() => client.get("/api/v1/balances", { query: input })),
  );

  server.registerTool(
    "get_management_dashboard",
    {
      title: "Get management dashboard",
      description:
        "Get the management dashboard widgets available to the connected user.",
      inputSchema: {},
    },
    async () => call(() => client.get("/api/v1/management/dashboard")),
  );
}

function registerInventoryTools(server: McpServer, client: ToplegenClient): void {
  const uuid = z.string().uuid();
  const kind = z.enum(['product.create', 'inventory.current_balance']);
  const base = '/api/v1/inventory';
  const readOptions = { timeoutMs: 15_000 };
  const writeOptions = { timeoutMs: 30_000 };
  const recovery = (kind: string, operationId: string, by: 'prepare' | 'action') => ({
    tool: 'get_inventory_action', arguments: { kind, operationId, by }, path: `${base}/actions/lookup`, method: 'GET',
  });
  const write = async (request: () => Promise<unknown>, selector: ReturnType<typeof recovery>) => {
    try { return ok(await request()); }
    catch (error) {
      if (error instanceof ToplegenApiError && error.status < 500) return fail(error);
      const payload = { outcome: 'uncertain', recovery: selector,
        message: 'The write may have committed. Preserve the original operation UUID and payload. Read the action; missing/prepared is not proof of rollback. Do not automatically POST again.' };
      return { ...ok(payload), structuredContent: payload, isError: true };
    }
  };
  server.registerTool('inventory_capabilities', {
    title: 'Read agent inventory capabilities',
    description: 'Read supported product/stock operations and the current tenant principal permissions. A missing tool means the connection needs refresh/upgrade; permitted=false means permission denial; unsupported scenarios are explicit. No business mutation.',
    inputSchema: z.strictObject({}),
  }, async () => call(() => client.get(`${base}/capabilities`, readOptions)));
  for (const resource of ['balances', 'movements'] as const) server.registerTool(`list_inventory_${resource}`, {
    title: `Read inventory ${resource}`, description: `Read paginated native inventory ${resource}. Requires inventory.read. No writes, no financial/customer workspace links.`,
    inputSchema: z.strictObject({ productId: uuid.optional(), limit: z.number().int().min(1).max(100).optional(), offset: z.number().int().min(0).optional() }),
  }, async (query) => call(() => client.get(`${base}/${resource}`, { ...readOptions, query })));
  const product = z.strictObject({ internalCode: z.string().min(1), defaultName: z.string().min(1), baseUom: z.string().min(1), isActive: z.boolean(),
    tracksSerial: z.boolean().optional(), tracksBatch: z.boolean().optional(), brand: z.string().optional(), manufacturer: z.string().optional(),
    category: z.string().optional(), description: z.string().optional(), manufacturerPartNumber: z.string().nullable().optional() });
  const line = z.strictObject({ productId: uuid, uom: z.string().min(1), countedQuantity: z.number().finite().min(0), wholeProductAcknowledged: z.boolean(),
    serialNumber: z.string().min(1).optional(), batchNumber: z.string().min(1).optional() });
  const command = z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('product.create'), operationId: uuid, product }),
    z.strictObject({ kind: z.literal('inventory.current_balance'), operationId: uuid, mode: z.string().min(1), sourceReference: z.string().min(1), observedAt: z.string().datetime({ offset: true }),
      lines: z.array(line).min(1).max(100), excludedProductIds: z.array(uuid).max(100), kits: z.array(z.strictObject({ kitProductId: uuid, complete: z.boolean(), compositionConfirmed: z.boolean(), componentProductIds: z.array(uuid).max(100) })).max(100) }),
  ]);
  server.registerTool('prepare_inventory_action', {
    title: 'Prepare confirmed facts for product or current stock',
    description: 'Prepare only; no Product or movement is created. First use list_products/resolve_product. product.create requires products.read/write. inventory.current_balance requires inventory.read/write + products.read. mode=current_balance records a counted remainder, not historical receipt/issues. Supply explicit observation date/source, exact SKU/unit and remaining kit components; excluded issued items never restock. For untracked products wholeProductAcknowledged=true means the total product balance, never merely this lot. Missing/contradictory facts block. Retain operationId; present immutable preview before confirm. No automatic retries.',
    inputSchema: z.strictObject({ command }),
  }, async ({ command }) => write(() => client.post(`${base}/actions/prepare`, command, writeOptions), recovery(command.kind, command.operationId, 'prepare')));
  server.registerTool('confirm_inventory_action', {
    title: 'Confirm one reviewed product or stock preview',
    description: 'Only after explicit user acceptance of the exact prepared effect. Supply the original action kind/id/hash and a fresh retained confirmation operationId once. Server checks current permissions and unchanged native state, then atomically writes effects/audit/receipt. On timeout or uncertain acknowledgement use get_inventory_action by action; never POST automatically. Historical reconstruction and whole-kit/component double counts are unsupported.',
    inputSchema: z.strictObject({ kind, actionId: uuid, operationId: uuid, previewHash: z.string().regex(/^[a-f0-9]{64}$/), confirmed: z.literal(true) }),
  }, async ({ kind, actionId, ...body }) => write(() => client.post(`${base}/actions/${encodeURIComponent(actionId)}/confirm`, body, writeOptions), recovery(kind, actionId, 'action')));
  server.registerTool('get_inventory_action', {
    title: 'Recover an inventory action without writing',
    description: 'Read the original actor-owned preview/receipt by prepare key, confirm key or action UUID, under current read grants. No business write or paid AI. missing/prepared does not prove a timed-out write rolled back. Keep the original operation UUID/payload; do not automatically re-prepare or re-confirm.',
    inputSchema: z.strictObject({ kind, operationId: uuid, by: z.enum(['prepare', 'confirm', 'action']).default('prepare') }),
  }, async (query) => call(() => client.get(`${base}/actions/lookup`, { ...readOptions, query })));
}

// Mirror the public wire contract; the shared API parser/service owns validation
// and all current-authority/source/revision decisions, including conditional reasons.
function reviewCommandSchema() {
  const revision = z.number().int().min(0).max(2147483646);
  const uuid = z.string().length(36).regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
  const hash = z.string().regex(/^[a-f0-9]{64}$/);
  const reason = z.string().trim().min(1).max(1000);
  const text = (max: number) => z.string().max(max).nullable();
  const decimal = (scale: number) => z.string().regex(new RegExp(`^(?:0|[1-9]\\d{0,${17 - scale}})(?:\\.\\d{1,${scale}})?$`)).nullable();
  const facts = z.strictObject({ sku: text(160), mpn: text(160), brand: text(160), description: text(1000), quantity: decimal(4), unit: text(40), unitPrice: decimal(6), currencyCode: z.string().regex(/^[A-Z]{3}$/).nullable() });
  const productChoice = z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("unresolved") }),
    z.strictObject({ kind: z.literal("catalog"), productId: uuid, selection: z.enum(["suggestion", "manual"]) }),
    z.strictObject({ kind: z.literal("proposal"), proposalId: uuid }),
  ]);
  const counterpartyChoice = z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("unresolved") }),
    z.strictObject({ kind: z.literal("company"), companyId: uuid, contactId: uuid.nullable(), selection: z.enum(["suggestion", "manual"]) }),
    z.strictObject({ kind: z.literal("proposal"), proposalId: uuid }),
  ]);
  const payload = z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("product"), value: z.strictObject({ name: z.string().trim().min(1).max(500), sku: text(160), mpn: text(160), brand: text(160), description: text(1000), unit: text(40) }) }),
    z.strictObject({ kind: z.literal("company"), value: z.strictObject({ displayName: z.string().trim().min(1).max(500), senderEmail: z.string().email().max(254).nullable(), senderDomain: text(253) }) }),
  ]);
  const base = { operationId: z.string().uuid(), expectedGeneration: revision, expectedSourceHash: hash, expectedRevision: revision };
  const item = { ...base, command: z.literal("item"), itemId: uuid, expectedItemRevision: revision };
  return z.union([
    z.strictObject({ ...item, action: z.literal("accept"), facts: facts.partial().optional(), productChoice, reason: reason.optional() }),
    z.strictObject({ ...item, action: z.enum(["reject", "reopen"]), reason }),
    z.strictObject({ ...base, command: z.literal("counterparty"), expectedCounterpartyRevision: revision, expectedSenderHash: hash, choice: counterpartyChoice, reason: reason.optional() }),
    z.strictObject({ ...base, command: z.literal("proposal"), action: z.literal("create"), itemId: uuid.nullable(), expectedTargetRevision: revision, expectedSenderHash: hash.optional(), payload, reason: reason.optional() }).refine((command) => (command.payload.kind === "product") === (command.itemId !== null), "Proposal anchor must match its kind"),
    z.strictObject({ ...base, command: z.literal("proposal"), action: z.literal("edit"), proposalId: uuid, expectedProposalRevision: revision, expectedTargetRevision: revision, expectedSenderHash: hash.optional(), payload, reason: reason.optional() }),
    z.strictObject({ ...base, command: z.literal("proposal"), action: z.literal("withdraw"), proposalId: uuid, expectedProposalRevision: revision, expectedTargetRevision: revision, expectedSenderHash: hash.optional(), reason }),
  ]);
}

async function extractionWrite(
  write: () => Promise<unknown>,
  recovery: { tool: string; arguments: Record<string, string>; path: string },
) {
  try {
    return ok(await write());
  } catch (error) {
    if (error instanceof ToplegenApiError) return fail(error);
    // A transport/read failure cannot prove that the server did not commit.
    // Never retry, replay or automatically start a paid refresh here.
    const payload = {
      outcome: "uncertain",
      error: { code: "WRITE_ACKNOWLEDGEMENT_UNKNOWN", message: "The write may have completed. Do not replay it or automatically refresh. Read the canonical GET before deciding another action." },
      recovery: { ...recovery, method: "GET" },
    };
    return { ...ok(payload), structuredContent: payload, isError: true };
  }
}

function registerPortalTools(server: McpServer, client: ToplegenClient): void {
  server.registerTool(
    "portal_get_me",
    {
      title: "Portal profile",
      description: "Return the active portal user and supplier context.",
      inputSchema: {},
    },
    async () => call(() => client.get("/portal/api/v1/me")),
  );

  server.registerTool(
    "portal_list_orders",
    {
      title: "List portal orders",
      description: "List orders visible to the portal user.",
      inputSchema: {},
    },
    async () => call(() => client.get("/portal/api/v1/orders")),
  );

  server.registerTool(
    "portal_get_order",
    {
      title: "Get portal order",
      description: "Get one order visible to the portal user.",
      inputSchema: { id: z.string() },
    },
    async ({ id }) =>
      call(() => client.get(`/portal/api/v1/orders/${encodeURIComponent(id)}`)),
  );

  server.registerTool(
    "portal_list_shipments",
    {
      title: "List portal shipments",
      description: "List shipments visible to the portal user.",
      inputSchema: {},
    },
    async () => call(() => client.get("/portal/api/v1/shipments")),
  );

  server.registerTool(
    "portal_get_shipment",
    {
      title: "Get portal shipment",
      description: "Get one shipment visible to the portal user.",
      inputSchema: { id: z.string() },
    },
    async ({ id }) =>
      call(() =>
        client.get(`/portal/api/v1/shipments/${encodeURIComponent(id)}`),
      ),
  );

  server.registerTool(
    "portal_list_documents",
    {
      title: "List portal documents",
      description: "List documents visible to the portal user.",
      inputSchema: {},
    },
    async () => call(() => client.get("/portal/api/v1/documents")),
  );

  server.registerTool(
    "portal_get_balance",
    {
      title: "Get portal balance",
      description: "Get AR balance visible to the portal user.",
      inputSchema: {},
    },
    async () => call(() => client.get("/portal/api/v1/balance")),
  );

  server.registerTool(
    "portal_list_rfqs",
    {
      title: "List portal RFQs",
      description: "List RFQs visible to the portal user.",
      inputSchema: {},
    },
    async () => call(() => client.get("/portal/api/v1/rfqs")),
  );

  server.registerTool(
    "portal_create_rfq",
    {
      title: "Create portal RFQ",
      description:
        "Create an RFQ as the portal user for their own company. Sends Idempotency-Key.",
      inputSchema: {
        desiredDate: z.string().optional(),
        notes: z.string().optional(),
        idempotencyKey: z.string().optional(),
        lines: z
          .array(
            z.object({
              requestedText: z.string(),
              quantity: rfqQuantitySchema(),
              uomCode: z.string().default("pcs"),
            }),
          )
          .min(1),
      },
    },
    async ({ idempotencyKey, ...input }) =>
      call(() =>
        client.post("/portal/api/v1/rfqs", input, {
          idempotencyKey:
            idempotencyKey ?? client.makeIdempotencyKey("portal-rfq-create"),
        }),
      ),
  );

  server.registerTool(
    "portal_list_quotations",
    {
      title: "List portal quotations",
      description: "List quotations visible to the portal user.",
      inputSchema: {},
    },
    async () => call(() => client.get("/portal/api/v1/quotations")),
  );

  server.registerTool(
    "portal_get_quotation",
    {
      title: "Get portal quotation",
      description: "Get one quotation visible to the portal user.",
      inputSchema: { id: z.string().min(1) },
    },
    async ({ id }) =>
      call(() =>
        client.get(`/portal/api/v1/quotations/${encodeURIComponent(id)}`),
      ),
  );

  for (const action of ["accept", "decline", "discuss"] as const) {
    server.registerTool(
      `portal_${action}_quotation`,
      {
        title: `${action[0]!.toUpperCase()}${action.slice(1)} portal quotation`,
        description: `${action} the exact revision returned by portal_get_quotation. Supply its revision proof and a stable idempotencyKey. After uncertain acknowledgement read current state before explicitly replaying the same body/key; never generate a new key.`,
        inputSchema: {
          confirmed: z.literal(true),
          id: z.string().min(1),
          idempotencyKey: z.string().min(1).max(160),
          revision: revisionProofSchema(),
          ...(action === "decline"
            ? { reason: z.string().max(2000).optional() }
            : {}),
          ...(action === "discuss"
            ? { message: z.string().min(1).max(5000) }
            : {}),
        },
      },
      async (input) => {
        const { confirmed: _confirmed, id, idempotencyKey, ...body } = input;
        return call(() =>
          client.post(
            `/portal/api/v1/quotations/${encodeURIComponent(id)}/${action}`,
            body,
            {
              idempotencyKey,
              timeoutMs: 35_000,
            },
          ),
        );
      },
    );
  }
}

function revisionProofSchema() {
  return z.strictObject({ revisionId: z.string().min(1), revisionNo: z.number().int().min(1), revisionSnapshotHash: z.string().regex(/^[a-f0-9]{64}$/) });
}

function registerParticipantTools(server: McpServer, client: ToplegenClient): void {
  const participants = z.strictObject({
    scheme: z.enum(['dealer_sale', 'direct_customer', 'customer_quote_dealer_order']),
    dealer: z.string().uuid(), endCustomer: z.string().uuid(), quoteRecipient: z.string().uuid(),
    buyerPayer: z.string().uuid(), shipTo: z.string().uuid(), pricingParty: z.string().uuid(),
  });
  const common = { confirmed: z.literal(true), id: z.string().min(1), idempotencyKey: z.string().min(1).max(160) };
  const recovery = ' Only after explicit user confirmation of all roles. Unknown legacy roles must not be guessed. On uncertain acknowledgement read current state, then explicitly replay only the identical body/key. No automatic retry or new key.';
  server.registerTool('get_rfq_participant_correction_impact', {
    title: 'Review linked RFQ documents before correcting the customer',
    description: 'Show current version and authorized counts of linked quotations and sales orders. Requires a staff user with rfq.read and companies.read.',
    inputSchema: z.strictObject({ id: z.string().uuid() }),
  }, async ({ id }) => call(() => client.get(`/api/v1/rfqs/${encodeURIComponent(id)}/participant-correction/impact`)));
  server.registerTool('confirm_rfq_participant_correction', {
    title: 'Correct one RFQ customer',
    description: 'After reviewing impact and receiving user confirmation, bind the requester or end customer to an existing active company using its exact tax ID and card UUID. Changing requester permanently hides the live RFQ from portal users. Requires rfq.read, rfq.write and companies.read. Read current state after uncertain acknowledgement and reuse the original body and key.',
    inputSchema: z.strictObject({ ...common, id: z.string().uuid(), idempotencyKey: z.string().trim().min(1).max(160), role: z.enum(['requester', 'endCustomer']),
      companyId: z.string().uuid(), taxId: z.string().trim().min(1).max(150), reason: z.string().trim().min(1).max(2000),
      expectedVersion: z.number().int().min(0).max(2147483646) }),
  }, async ({ confirmed: _confirmed, id, idempotencyKey, ...body }) => call(() => client.patch(
    `/api/v1/rfqs/${encodeURIComponent(id)}/participant-correction`, body, { idempotencyKey, timeoutMs: 35_000 },
  )));
  server.registerTool('confirm_rfq_participants', {
    title: 'Confirm RFQ transaction participants',
    description: 'Set explicit company IDs and scheme using rfq.write and companies.read; expectedVersion comes from get_rfq.' + recovery,
    inputSchema: z.strictObject({ ...common, expectedVersion: z.number().int().min(0), participants }),
  }, async ({ confirmed: _confirmed, id, idempotencyKey, ...body }) => call(() => client.patch(`/api/v1/rfqs/${encodeURIComponent(id)}/participants`, body, { idempotencyKey, timeoutMs: 35_000 })));
  server.registerTool('confirm_quotation_participants', {
    title: 'Confirm quotation revision participants',
    description: 'Set roles on an editable draft using quotation.manage and companies.read. Use exact revisionId/no and canonical currentRevisionSnapshotHash as baseSnapshotHash from get_quotation. Released revisions require a new revision.' + recovery,
    inputSchema: z.strictObject({ ...common, revisionId: z.string().min(1), revisionNo: z.number().int().min(1), baseSnapshotHash: z.string().regex(/^[a-f0-9]{64}$/), participants }),
  }, async ({ confirmed: _confirmed, id, idempotencyKey, ...body }) => call(() => client.patch(`/api/v1/quotations/${encodeURIComponent(id)}/participants`, body, { idempotencyKey, timeoutMs: 35_000 })));
  server.registerTool('get_quotation_conversion_preview', {
    title: 'Read accepted quotation conversion preview',
    description: 'Read exact accepted revision proof, participants and customer total before converting. Requires quotation.read and sales_order.manage. No costs or mutation.',
    inputSchema: { id: z.string().min(1) },
  }, async ({ id }) => call(() => client.get(`/api/v1/quotations/${encodeURIComponent(id)}/conversion-preview`)));
  server.registerTool('confirm_quotation_conversion', {
    title: 'Confirm accepted quotation conversion',
    description: 'Create the order from the exact accepted preview after showing roles and price to the user. Requires quotation.read and sales_order.manage.' + recovery,
    inputSchema: z.strictObject({ ...common, ...revisionProofSchema().shape }),
  }, async ({ confirmed: _confirmed, id, idempotencyKey, ...body }) => call(() => client.post(`/api/v1/sales-orders/from-quotation/${encodeURIComponent(id)}`, body, { idempotencyKey, timeoutMs: 35_000 })));
}

function rfqQuantitySchema() {
  return z.number().min(0.0001).max(1_000_000_000).multipleOf(0.0001).nullish();
}

function rfqActionLineSchema() {
  return z.object({
    requestedText: z.string(),
    quantity: rfqQuantitySchema(),
    uom: z.string().optional(),
    uomCode: z.string().optional(),
    productId: z.string().optional(),
    targetPrice: z.string().optional(),
    requestedDueDate: z.string().optional(),
  });
}

function operationalListSchema() {
  return {
    q: z.string().optional(),
    limit: z.number().int().min(1).max(100).optional(),
    offset: z.number().int().min(0).optional(),
  };
}

function quotationApprovalSchema(includeSnapshot: boolean) {
  return {
    id: z.string().min(1),
    revisionId: z.string().min(1),
    revisionNo: z.number().int().min(1),
    ...(includeSnapshot ? { revisionSnapshotHash: z.string().min(1) } : {}),
    reason: z.string().max(2000).optional(),
    idempotencyKey: z.string().max(160).optional(),
  };
}

async function call(fn: () => Promise<unknown>) {
  try {
    return ok(await fn());
  } catch (error) {
    return fail(error);
  }
}

