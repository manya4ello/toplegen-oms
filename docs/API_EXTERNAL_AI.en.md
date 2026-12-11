# Connecting An External AI To Toplegen

Staff members can save a Direct Trade draft with `POST /api/v1/direct-trade-drafts`, an `Idempotency-Key`, a mode and trade lines. Supplier and purchase currency are optional. Recording any purchase amount or unit price, including zero, requires a purchase currency. Search drafts by company, reference or line using `GET /api/v1/direct-trade-drafts?q=…`. Reopen the saved draft with `GET /api/v1/direct-trade-drafts/:id`. Send its `updatedAt` as `expectedUpdatedAt` with a fresh key to `PATCH /api/v1/direct-trade-drafts/:id` when adding purchase facts. Omitted fields are preserved. Confirm via `POST /api/v1/direct-trade-drafts/:id/confirm` with the current revision and a key. The posted record has the same ID and is available at `GET /api/v1/direct-trade-records/:id`. Drafts are excluded from turnover, inventory and balances. Staff accounts require purchase order permissions for these routes. Repricing or confirming a priced draft requires `pricing.cost.read`.

Trade analytics is available through GET /api/v1/analytics/trade/{sales|purchases} and the trade_analytics MCP tool. Pass from/to (inclusive calendar dates), by (company, month, product, brand, category, manager, country or currency), companyId, basis (commitment or invoices) and optionally view=facts, group, limit and offset. Decimal amounts are strings. Null amounts and missing rates are explicit. Service accounts can request sales with sales_order.read. Purchases require a human principal with purchase_order.read and pricing.cost.read. Restricted managers see their own documents.

Use `coverage=missing_rate|missing_currency|missing_amount` to filter report facts. With `missing_amount`, optional `amountIssue` selects `missing_trd_price`, `missing_quantity`, `missing_line_amount`, or `missing_document_amount`. Coverage counts apply to the filtered scope before pagination. `missingAmountReasons` contains reason counts and each fact carries its document link. Facts expose `rate` (ILS per native unit), `rateDate`, `rateSource` and `rateBasis` (`identity`, `same_day`, or `prior_day`). Reports use the positive direct rate on the UTC reporting date or the latest valid earlier rate. New Bank of Israel entries distinguish the supplied publication date from the observation date when none is present. New shared open.er-api entries use both quotes from their own dated USD snapshot. Reports and Currency Rates exclude legacy shared Open entries of unverified origin and other tenants' manual entries. Explicit zero needs no FX. Missing currency, rate and amount remain separate.

Currency Rates history uses the requested date for both sides of a cross-currency pair. It divides the source currency's authorized ILS rate by the target currency's authorized ILS rate. Each side uses the same date or its latest eligible earlier date. The result is null if either side is unavailable, and the rate is 1 when the two valid codes are the same.

To record a Direct Trade sale with a known amount and currency, supply `saleTotalAmount` and `saleCurrencyCode` to `POST /api/v1/direct-trade-records` or the `create_direct_trade_record` tool and omit `saleDate` if the original has no date. A sale total, including zero, requires an explicit currency. The stored date stays null. On the commitment basis, sales analytics uses the record's UTC creation day for this sale and marks its fact rows `dateSource: "record_created_at"`. The `undatedSaleDocuments` count covers unique trades matching the current period and filters before pagination. Each group has its own count. `unassignedSaleCurrencyDocuments` counts visible undated legacy trades excluded due to a missing or invalid currency across all dates in the selected company scope. This diagnostic is independent of period and fact grouping. Customer cadence and follow-up use source dates. A confirmed date supplied later moves the sale to that period. Invoice analytics uses issued invoice dates.

This guide is for users and administrators connecting an external AI agent, script, or integration platform to Toplegen.

Confirmation rechecks the linked contract and shipments. If a contract has closed, a failed confirmation leaves the draft available under the same ID. To unlink the contract and its shipments, send `contractId: null` and `shipmentIds: []` in the draft PATCH with the current `expectedUpdatedAt` and a new `Idempotency-Key`. A replacement contract and any selected shipments must be valid for the trade. Changing links requires `purchase_order.write`, `companies.read` and access to the affected contracts. When the old or new selection includes shipments, `shipment.read` is also required.

## Currency directory

Staff with `dashboard.read` can read the installation’s currency directory using `GET /api/v1/reference-data/currencies`. In a staff OAuth MCP connection, call `list_currencies` without arguments. The response contains a `currencies` array of entries with `code`, `name` and `symbol`. An empty directory returns an empty array. Use the returned `code` when selecting a currency for a trade.

## Summary

BUG-238 adds the inventory action surface described below in the engineering candidate. Independent acceptance and the combined wave release are separate; these tools must not be described as available on an older running installation.

- Tenant users connect external AI through remote MCP at `https://api.toplegen.com/mcp` and Toplegen OAuth.
- Portal users connect through a portal API token in `/portal/settings`.
- The user does not create or copy a token: the AI client opens Toplegen, where the user signs in and approves access.
- Personal access tokens in `/app/settings/api-tokens` are retained only for developer-owned direct REST integrations.
- OAuth grants and developer tokens act strictly as the approving user: same roles, permissions, and tenant isolation.
- Portal tokens are limited to the active portal membership: that customer company, orders, shipments, documents, balance, RFQs, and quotations.
- The public API contract is exposed at `/api/v1/openapi.json`.
- AI mutations must use structured feedback and their documented concurrency/recovery contract; business writes using the idempotency ledger require `Idempotency-Key`.

## Product creation and current inventory through an agent

Start with `inventory_capabilities`. It distinguishes a supported operation from missing current permissions; a tool absent from discovery may require a connection/tool-list refresh or installation upgrade. Portal clients do not receive these tools. An external AI client uses a human-linked tenant OAuth grant or human developer PAT and that human's current permissions. Internal accounts with persisted `principalType=ai` remain rejected by external bearer authentication, including OAuth; BUG-238 does not change this boundary.

| Tool | REST route | Authority |
|---|---|---|
| `inventory_capabilities` | `GET /api/v1/inventory/capabilities` | Authenticated tenant principal |
| `list_inventory_balances` | `GET /api/v1/inventory/balances` | `inventory.read` |
| `list_inventory_movements` | `GET /api/v1/inventory/movements` | `inventory.read` |
| `prepare_inventory_action` | `POST /api/v1/inventory/actions/prepare` | Product: `products.read/write`; stock: `products.read`, `inventory.read/write` |
| `confirm_inventory_action` | `POST /api/v1/inventory/actions/{actionId}/confirm` | Same current write grants, original actor |
| `get_inventory_action` | `GET /api/v1/inventory/actions/lookup` | Original actor plus matching read grant |

First search with `list_products` or `resolve_product`. Missing products use `kind=product.create`, an explicit internal code/name/base unit/active flag and a retained UUID `operationId`. Preparation writes only a durable preview. Show that preview to the operator, then confirm its exact `actionId`/`previewHash` with `confirmed=true` and one retained confirmation UUID. The receipt returns the canonical Product ID; existing/ambiguous products must be selected instead of duplicated. MCP preparation wraps the REST body in `{ "command": ... }`.

For stock, select `kind=inventory.current_balance`, `mode=current_balance`, a source reference and timezone-qualified `observedAt`, and provide canonical product IDs, units and **final counted quantities**. Supply `excludedProductIds` and `kits` explicitly, using empty arrays when none apply. Untracked products require `wholeProductAcknowledged=true`: the number is the entire product balance, not merely the remainder of one lot. Tracked products require their batch/serial identity. Preview shows before/count/delta; confirm writes native stock-count corrections atomically, or a no-op receipt when nothing changes. Zero untracked counts are not accepted; already-issued items are excluded, not restocked.

A partly dismantled kit is represented by confirmed remaining components and explicitly excluded issued components, never both a whole kit and its contents. Unknown composition or contradictory quantities block confirmation. Historical receipt/issue reconstruction is explicitly unsupported here; no PO, SO, Direct Trade or finance entry is invented. Observation time is a physical-count fact, not an invoice date; it cannot precede relevant subsequent movements or be in the future. The movement takes effect at confirmation time. Relevant stock/catalog changes invalidate the preview and require explicit preparation again.

After a lost reply, use `get_inventory_action` with the original kind and `by=action`/`operationId=actionId`, or `by=prepare|confirm` with the original corresponding UUID. Lookup never writes. `missing` or `prepared` does not prove a timed-out confirmation rolled back. Do not automatically repeat POST or generate another key. Exact replay returns the retained receipt; changed payload or a second confirmation key conflicts. Committed receipts survive preview expiry and restart. New MCP inventory reads have a 15-second fetch/body deadline, writes 30 seconds; timeout reports uncertain acknowledgement and read-only recovery.

## Connect An External AI

Consent and human PAT creation/rotation require a current browser session; a PAT/MCP token cannot approve a new connection. A completed password reset, login change, confirmed email change, or deactivation permanently revokes that person's PATs, MCP grants, and unused codes. After completion, sign in again; if the account is disabled, first wait for reactivation. Reconnect the client and create a new developer PAT if needed. Reactivation does not restore old access. Service tokens and portal credentials follow their own access rules. Administrators cannot yet list or individually revoke other people's PATs or MCP connections.

For a tenant user, open **Settings -> AI & API**, select the AI client, and follow the client-specific steps. The screen covers OpenClaw, Claude, ChatGPT, and a generic remote-MCP client. Setup is complete only when the client appears under **Connected AI clients**.

The consent request description includes `redirectHost` (host and port of the registered `redirect_uri`), `redirectLoopback` (a local HTTP receiver at `127.0.0.1`, `localhost`, or `[::1]`), and `clientVerified: false`. The app chooses its own name. Display the receiver and warning before approval; missing or inconsistent receiver details must not offer access approval.

The simplest path is to select **Copy instructions for AI** and send the ready-made text in the chat with the AI being connected. The instruction includes the current installation's MCP address. The AI must identify its client and version, open integration settings itself when possible, or guide the user through exact steps one at a time. Passwords, one-time codes, cookies, and tokens stay with the user: sign-in and OAuth consent happen only in the Toplegen window.

- **OpenClaw**: Control UI -> **Settings -> MCP -> Add server**; use name `Toplegen`, transport `Streamable HTTP`, URL `https://api.toplegen.com/mcp`, and auth `OAuth`. Save and complete the offered sign-in. If Settings -> MCP or OAuth is absent, an administrator must update the installation.
- **Claude**: **Customize -> Connectors -> + -> Add custom connector**; paste the URL, select **Add**, then **Connect**. On Team/Enterprise, an Owner adds the connector before members connect their own accounts.
- **ChatGPT**: available for supported Business and Enterprise/Edu workspaces. An administrator enables Developer mode; then use **Settings -> Apps -> Create**, enter the MCP URL, run **Scan tools**, complete OAuth, and select **Create**. A missing Create action is a ChatGPT plan or role limitation.
- **Other client**: it must support remote MCP Streamable HTTP and OAuth discovery. A manually pasted Bearer token is not the end-user flow.

Toplegen uses authorization code with PKCE S256. New clients use immutable rotating_v2: refresh consumes the token and issues a new pair; reuse revokes the connection. Serialize refresh requests. Previous access tokens retain only their original expiry. Existing clients and their new grants retain legacy_stable_v1: stable tokens and the original absolute 90-day refresh expiry. This compatibility exception is not full OAuth 2.1 compliance; upgrade requires explicit new-client reconnect/consent. A lost rotating refresh reply requires reconnect, never automatic mutation replay. Only hashes are stored; every operation checks current actor permissions, resource and revocation.

Official instructions: [OpenClaw](https://docs.openclaw.ai/tools/mcp), [Claude](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp), and [ChatGPT](https://help.openai.com/en/articles/12584461-developer-mode-apps-and-full-mcp-connectors-in-chatgpt-beta). Do not work around an incompatible client by placing a literal PAT in its MCP configuration.

## Personal API Token For A Developer Integration

For direct REST access without MCP:

1. Open `/app/settings/api-tokens` and expand **Developer access**.
2. Create a token with a clear name and expiry.
3. Copy the raw token immediately; it is shown only once.
4. Store it only in the integration's secret manager.

For a portal user:

1. Open `/portal/settings`.
2. In **API tokens**, create a token, for example `Codex portal helper`.
3. Copy the raw token immediately; it is shown only once.
4. Store the token in the external tool's secret manager.

Toplegen stores only the token hash and display prefix. Revocation, expiry, user deactivation, and permission changes take effect immediately.

## Service account for an external agent

For a permanent agent that works on its own and must not inherit a person's rights. A `principalType=service` account has no password, sign-in, invitation or OAuth, and does not appear among employees or assignees. An administrator with `users.manage` creates it and issues its token on `/app/settings/service-accounts` or through `/service-accounts`, only from their own browser session; a token still cannot issue a token (`API_TOKEN_CHAINING_FORBIDDEN`). The token is shown once, lives up to 365 days, and is rotated in the same place.

The single role `service_agent` cannot be given to a person or edited. Purchase costs, margin, supplier documents and stock are unavailable. Customer debt is available only through the narrow customer-balances projection below; a supplier directory record does not expose buying transactions.

Everything is closed by default, reads included: `AuthGuard` lets a service account reach only routes marked `@AllowServicePrincipal`; other routes answer `403 SERVICE_PRINCIPAL_ROUTE_FORBIDDEN`. Confirming an order, shipping, payment, approval and sending remain unavailable. Raw attachments, supplier documents, offer comparison, native `procurement/*`, broad reports and exports remain closed. The narrow customer document, balance and direct-trade projections below do not open those broad surfaces.

Open, only under `/api/v1`. Quotation from RFQ and draft row editing are closed: there the system computes the price, and without a markup rule it equals the purchase price.

- reads: companies, products, RFQs, quotations, customer orders and their status, purchase orders, shipments, own tasks, own tokens (`GET /api/v1/tokens`, shows expiry);
- resolving: `POST /api/v1/entities/resolve/{company,contact,product,phone}`;
- creating: `POST /api/v1/tasks`, `POST /api/v1/rfqs`, `POST /api/v1/quotations` (the agent sets the price itself, explicitly).

**What the responses show.** Quotation prices and amounts show only on a sent revision and on a draft this service account created itself; on another draft they are `null`. A purchase order is an explicit list of fields: number, status, linked order, dates, whether confirmed and the kind of exception, line quantities; search `q` matches only its number and the customer order number. Shipment search covers the number, tracking and order numbers, and `companyId` shows only shipments of that company's orders. By default, a global interceptor removes supplier, cost, margin and buying fields, bank details, balances, stock, approval reasons and `timeline` from the JSON. A shipment that is not outgoing hides `fromLocation`, `routeLabel`, `portOfLoading` and `departureAirport`, which come from the supplier. Supplier companies stay visible as directory records, because a known supplier must be recognisable. They carry no link to prices or orders, and a pure supplier's terms and notes are hidden. **Free text cannot be cleaned**: notes and next actions written by staff may name a supplier, so do not pass them straight to a customer.

**How this agrees with the `principalType=ai` rule.** That rule is unchanged: the internal AI employee still cannot sign in or use a token. A service account is a different subject: not a Toplegen employee but an external system an administrator registered and can disable. Every way a person gets in (password, session, OAuth, password reset, invitation) now admits only `human`.

**What the API gives the agent.**

- `GET /api/v1/sales-orders/:id/status` — stage, what shipped per line, where the shipments are (from, to, customs, current milestone), what the order waits for (unfinished purchase orders and shipments, the order's tasks, open quantity with no source), what is next, and when the data last changed. No prices. A task's title, party name and reason show only when it waits for a customer or someone internal; otherwise it may be a supplier. A shipment that is not outgoing hides its origin. A section the caller may not read comes with `available=false`, not empty. With `?companyId=`, another company's order answers 404, like a missing one.
- `GET /api/v1/sales-orders?q=` also searches the customer's order number (`sourceReference`).
- Staff order detail and `get_sales_order` return `order.notes` and `order.notesUpdatedAt`. To replace or clear notes, use `PATCH /api/v1/sales-orders/:id/notes` or `update_sales_order_notes` with `{notes, expectedUpdatedAt}`. The REST request requires `sales_order.manage` and an `Idempotency-Key`. The MCP tool requires explicit user confirmation. Notes accept up to 30,000 characters. A stale revision returns `409` with `SALES_ORDER_CHANGED`. Customer-facing accounts cannot read these notes.
- `POST /api/v1/entities/resolve/phone` with `{"phone": "..."}` — the company by a contact's `phone` or `mobile`, or a WhatsApp channel. Spelling does not matter: `+972…`, `00972…`, `050-…`; a local form is read by the organization's country (`tenant.country`), and a country without a rule compares digit for digit. A number on two companies answers `ambiguous` and identifies nobody, even for a caller who sees only one of them. Two numbers in one field do not count as a number.
- `POST /api/v1/tasks` with an `Idempotency-Key` header — a task for a person. The executor fields `executorType`, `executorId`, `executorName` are refused with `AI_IDENTITY_IMPERSONATION_FORBIDDEN`, as on update.

## Authentication

Send the token with every request:

```bash
Authorization: Bearer tpl_pat_...
```

For portal API:

```bash
Authorization: Bearer tpl_portal_pat_...
```

Do not put the token in URLs, prompt history, screenshots, or source control.

## Remote MCP Contract

The remote endpoint uses MCP Streamable HTTP. Protected-resource metadata is available at `/.well-known/oauth-protected-resource/mcp`, and authorization-server metadata is available at `/.well-known/oauth-authorization-server`. AI clients can register as public clients through dynamic client registration. Toplegen accepts exact HTTPS redirects and native-client loopback redirects, supports only `authorization_code`/`refresh_token`, requires PKCE S256, and exposes the `mcp:tools` scope.

MCP wraps the REST API as named tools. Most mutation tools add a new UUID `Idempotency-Key` when the caller omits one. `create_sales_order_demand_inquiries` deliberately requires an explicit `idempotencyKey`: create and persist the key before the first call, then reuse it after a timeout or unknown response. MCP provenance is derived from the OAuth grant, never from a caller-controlled header.

Portal mode for customers/dealers:

```json
{
  "mcpServers": {
    "toplegen-portal": {
      "command": "pnpm",
      "args": ["--dir", "/path/to/OMS Delta", "--filter", "@toplegen/mcp", "start"],
      "env": {
        "TOPLEGEN_BASE_URL": "https://portal.toplegen.com",
        "TOPLEGEN_AUTH_MODE": "portal",
        "TOPLEGEN_PORTAL_TOKEN": "tpl_portal_pat_..."
      }
    }
  }
}
```

After connecting, verify that the client exposes `list_companies`, `create_company`, `list_my_tasks`, and `prepare_rfq`. Portal mode remains a separate bounded PAT integration and is not part of the tenant remote OAuth endpoint.

Tenant MCP tools are grouped by routine work:

- CRM: `list_companies`, `resolve_company`, `create_company`, and `update_company`; both mutations require `confirmed=true`, `companies.write`, and an idempotent request;
- Controlled work includes `list_my_tasks`, `get_task`, `create_corrective_action_task` and `update_task`. Read the current revision before applying a corrective-action decision. [Corrective-action workflow](WORKFLOWS.md#follow-a-nonconformity-through-verification)
- Inbox: `inbox_list`, `inbox_get`, and `inbox_set_outcome`; the mutation requires `confirmed=true`, the current `expectedVersion`, and changes Toplegen only;
- quotations: `list_quotations`, `get_quotation`, `confirm_quotation_from_awarded_rfq`, `confirm_quotation`, `request_quotation_approval`, `approve_quotation`, `reject_quotation_approval`;
- execution status: `list_sales_orders`, `get_sales_order`, `list_purchase_orders`, `get_purchase_order`, `list_shipments`, `get_shipment`;
- finance and management reads: `get_balances`, `get_management_dashboard`;
- existing CRM/catalog/RFQ tools remain available.

Every remote tenant tool runs as the user who approved OAuth access. The schemas do not accept an AI employee identity, and the API rejects task executor impersonation fields. An AI employee principal cannot log in, own a PAT session, or be selected as the connected MCP human.

Portal MCP tools are grouped by the bounded customer contract:

- customer reads: `portal_get_me`, order, shipment, document, balance, RFQ, and quotation list/detail tools;
- mutations: `portal_create_rfq`, `portal_accept_quotation`, `portal_decline_quotation`, and `portal_discuss_quotation`;
- every mutation is company-scoped and idempotent; no supplier self-service or customer delivery-confirmation tool is exposed.

## How The AI Should Read Data

Use stable REST endpoints for reads:

Tenant user:

- `GET /api/v1/companies?q=...`
- `GET /api/v1/products?q=...`
- `GET /api/v1/rfqs?status=open`
- `GET /api/v1/tasks?includeCompleted=false`
- `GET /api/v1/inbox?status=new`
- `GET /api/v1/inbox/{threadId}`
- `GET /api/v1/quotations`
- `GET /api/v1/sales-orders`
- `GET /api/v1/procurement/demand-groups/{demandGroupId}/eligible-suppliers`
- `GET /api/v1/purchase-orders`
- `GET /api/v1/purchase-orders/{id}`
- `GET /api/v1/shipments?direction=incoming`
- `GET /api/v1/balances`
- `GET /api/v1/management/dashboard`
- `GET /api/v1/companies/{id}`
- `GET /api/v1/products/{id}`
- `GET /api/v1/rfqs/{id}`
- detail routes for tasks, quotations, sales orders, purchase orders, and shipments under the same `/api/v1/{resource}/{id}` pattern.

Portal user:

- `GET /portal/api/v1/me`
- `GET /portal/api/v1/orders`
- `GET /portal/api/v1/orders/{id}`
- `GET /portal/api/v1/shipments`
- `GET /portal/api/v1/shipments/{id}`
- `GET /portal/api/v1/documents`
- `GET /portal/api/v1/balance`
- `GET /portal/api/v1/rfqs`
- `GET /portal/api/v1/quotations`
- `GET /portal/api/v1/quotations/{id}`

The response includes only data visible to the token owner.

## Reviewed Customer PO Intake

The existing application routes use the current bearer actor's permissions and visibility:

- `POST /sales-orders/customer-po-import/preview`, `sales_order.read`: source facts, canonical customer/product decisions and 1–10 exact original descriptors; 25 MiB per file, 50 MiB per package.
- An optional ISO calendar `promisedDate` in an active customer PO preview records the reviewed delivery promise. Omission leaves the date blank. `deliveryPromiseRequiresConfirmation` indicates the preview has no confirmed active promise. An order's effective date is exposed as `promisedDate`, with `promisedDateConfirmed` distinguishing confirmed values from blanks.
- `GET /sales-orders/customer-po-import/preview/{previewId}`, `sales_order.read`: the actor's tenant/kind-bound snapshot, applying canonical IDs or ready receipt, with current customer/SO visibility.
- `POST /sales-orders/customer-po-import/apply`, `sales_order.manage`: a 1–160 character `Idempotency-Key`; multipart `payload` JSON containing only `{previewId,previewHash,acknowledgedLineIds}`, `files` and positional `fileIds` JSON.

Preview freezes input, reconciliation, named unmatched lines and descriptors for 15 minutes. Apply cannot replace source facts, product mappings or metadata; changed data needs a new preview. Calculate SHA-256 from unchanged bytes and preserve the exact name/MIME/size/hash; the server verifies the complete package. Explicit acknowledgement retains unknown lines as `productId=null` without creating products. Unsupported native SO precision is refused rather than rounded.

The canonical boundary is tenant/customer/source kind/normalized reference. Native create/replay and source checkpoint commit atomically. Matching sources reuse the draft; changed facts/original metadata conflict. The durable receipt contains created/found/unmatched counts, canonical links and verified original hashes. Partial source storage remains recoverable: use lookup and retry the same reviewed request/key/files after the 60-second lease. Applied receipt replay needs no multipart, even after preview TTL. Paid source assertions do not create AR/payment.

The customer backend supports `executionAssessment=not_executed` for a draft and `executed` for a native archive SO (`origin=external_history`, `status=historical_executed`). `unknown` cannot apply. History preserves literal facts and originals without demand, AR/payment, tasks or stock movements. Ordinary mutations, sending, documents and linked operational writers refuse either history marker. Fresh preview-local line/file IDs replay to the same canonical order and originals while stored literal IDs remain immutable. These application routes introduce no `/api/v1` aliases or MCP tools. See `docs/EXTERNAL_DOCUMENT_INTAKE.ru.md` for the DTO and recovery contract. Supplier/shipment, UI and HTTP/browser release acceptance remain later FEAT-136 stages.

## RFQ And Quotation Contract

Public detail reads are `GET /api/v1/rfqs/{id}` and `GET /api/v1/quotations/{id}`. Authenticated application reads `GET /rfqs/{id}` and `GET /quotations/{id}` return the same complete workspace as their existing `/{id}/workspace` routes, with the same read permissions and actor-dependent pricing visibility. Missing or foreign-tenant records return 404.

Manual quotation creation accepts optional `linkedRfqId`; the RFQ number is derived from the tenant-local RFQ, never supplied by the caller. IDs are trimmed nonempty opaque strings, not restricted to UUIDs. Omission creates an unlinked quotation; supplied null, blank, array, object, or another non-string value is rejected. The quotation's stable `requesterCompanyId` must match the RFQ's: a missing/mismatched customer is 400, a missing/foreign RFQ is 404, and a customer-unresolved or terminal RFQ (`converted`, `lost`, `closed`, `cancelled`) is 409.

The quotation and RFQ summary/timeline association commit together. Manual association preserves RFQ status, next action and tasks; it does not award a supplier, copy supplier prices, send the quotation, or backfill historical links. An otherwise valid internal `POST /quotations` draft may remain unpriced. Public `POST /api/v1/quotations` and MCP `confirm_quotation` still require explicit positive line `unitPrice` or document-mode `totalAmount`; MCP also requires `confirmed=true`. `confirm_quotation` forwards the optional link and preserves a supplied `idempotencyKey` on retries. An existing linked quotation can be returned by `POST /api/v1/quotations/from-rfq/{rfqId}`; fresh creation through that route requires a complete awarded supplier pricing basis.

Quotation lists accept `linkedRfqId` on `GET /quotations`, `GET /api/v1/quotations`, and MCP `list_quotations`. The same trimmed nonempty string contract applies; blank or repeated/array query values are 400. A valid missing/foreign RFQ ID returns an empty tenant-local list. The filter intersects `companyId`, `status`, and `q` before sorting/pagination. Trimmed, case-insensitive substring search includes quotation number, customer name, linked RFQ number, line text, and quotation notes; it does not search supplier offers or a separate offer-number field.

### Correcting a customer on an existing RFQ

For a staff user, read `GET /api/v1/rfqs/{id}/participant-correction/impact` (`get_rfq_participant_correction_impact`, `rfq.read` + `companies.read`). The RFQ ID is a UUID. Inspect `participantsVersion`, `portalRequesterEffect` and the counts of visible quotations and sales orders. Each section returns `draft`, `issued`, `unissued` or the status `permission_required` without counts. Changing the requester permanently hides the live RFQ from both customers' portals, including after a reversal. Changing only the end customer preserves portal access.

With `rfq.read`, `rfq.write` and `companies.read`, submit `PATCH /api/v1/rfqs/{id}/participant-correction` after the operator reviews the impact. MCP uses `confirm_rfq_participant_correction` with `confirmed=true`. Send `role` (`requester` or `endCustomer`), the selected active card's UUID in `companyId`, its exact `taxId` as text, a nonblank `reason`, and `expectedVersion` from the impact read. Use an `Idempotency-Key`. After a lost acknowledgement, reread the RFQ and retry the identical body and key. A successful response returns the current RFQ workspace. Names without card IDs are unlinked. The metadata PATCH rejects attempts to set either company ID.

The separate `PATCH /api/v1/rfqs/{id}/participants` command requires a scheme and all six CRM IDs: `dealer` (intermediary), `endCustomer` (end user), `quoteRecipient` (recipient of the quotation), `buyerPayer` (buyer/payer), `shipTo` (delivery recipient) and `pricingParty` (pricing terms). The single-role correction records its reason in history and preserves existing commercial routing and linked documents.

For RFQ creation, including action prepare/confirm and portal submissions, omit `quantity` or send JSON `null` for unknown demand. A supplied RFQ quantity must be positive, at most 1,000,000,000, with up to four decimal places. Structured quotation drafts still require explicit selling unit prices. When quantity is pending, the line amount and overall total are undetermined. Enter the quantity in the authorized quotation row editor before approval or issue.

`PATCH /rfqs/{id}` and `PATCH /api/v1/rfqs/{id}` accept only `dealerCompanyName`, `endCustomerCompanyName`, `responsibleUser`, `assignedPurchaser`, `targetResponseAt`, `incotermCode`, `incotermPlace`, `notes` and `nextAction`. The company names are display metadata. An identified end customer or saved commercial route requires the participant editor to change the relevant company. Nonempty names are trimmed, null/whitespace clears the name, and omission keeps it. The target response accepts a valid date or an empty string to clear it. An empty object returns 400 `RFQ_PATCH_EMPTY`. Any unsupported field, including in a mixed request, returns 400 `RFQ_PATCH_FIELD_UNSUPPORTED`. An invalid value returns 400 before persistence, cache changes, audit or handoff. There is no general RFQ metadata-update MCP tool.

A metadata PATCH containing `status` rejects the whole request, including `notes`. Send `{"status":"under_review"}` to `PATCH /rfqs/{id}/status` for staff or `PATCH /api/v1/rfqs/{id}/status` for public clients. Save `{"notes":"…"}` separately on the corresponding metadata route above. With MCP, use `update_rfq_status` for the status change.

Saved RFQ line editing is unsupported. Any supplied `lines` key, including an empty array, null, or a wrong type, returns 400 with `code: RFQ_PATCH_FIELD_UNSUPPORTED` and `field: lines`; a mixed patch also rejects valid notes/owner changes. Use `notes` or `nextAction` to annotate the issue; an annotation does not correct a saved line. Only genuinely new lines can be appended through authenticated internal `POST /rfqs/{id}/lines` with `{ expectedLineCount, lines: [{ requestedText, quantity, uom }] }` and mandatory `Idempotency-Key`. There is no public append alias. Appending does not replace saved lines or rewrite quotations or supplier inquiries. Previously completed public PATCH keys retain their stored replay response; use a fresh key to evaluate a new request. A rejected fresh operation releases its idempotency reservation, allowing the same key to be retried after correcting the body.

Use the authenticated application supplier routes `GET /procurement/rfqs/{id}/eligible-suppliers`, then `POST /procurement/rfqs/{id}/inquiries` with `selections: [{"supplierCompanyId":"supplier-id","rfqLineIds":["rfq-line-id"]}]`. A preferred-supplier RFQ property does not replace inquiry selections. Source-thread provenance is intake-managed: `POST /rfqs/from-thread/{threadId}/preview` and `/confirm` create an RFQ from reviewed intake; they do not reassign an existing RFQ's source thread.

After attachment upload, use an ordinary authenticated entity list `GET /attachments/entity/rfq/{id}` or `GET /attachments/entity/quotation/{id}` **without** `Idempotency-Key`. That header on an entity list intentionally requests recovery of one upload result, not the ordinary entity attachment list. These are application routes with their existing authentication/permissions, not new `/api/v1` aliases or MCP tool families.

## Company Partial Updates

Internal PATCH /companies/{id} and public PATCH /api/v1/companies/{id} share one partial contract. Supply a nonempty object with at least one supported field: legalName, displayName, countryCode, taxId, manager, city, notes, roles, isActive, creditLimit, creditLimitCurrency, defaultPaymentTerms, defaultIncoterm. Notes-only and display-name-only edits preserve omitted values, managerUserId, contacts, bank accounts and addresses. Unsupported full-form extras are ignored when supported fields exist; an empty or unsupported-only object returns 400 COMPANY_UPDATE_EMPTY.

Strings are trimmed and countryCode is uppercased. Blank notes clear notes; explicit false remains false. Null clears only the four existing nullable commercial fields. One blank resulting name mirrors the other nonblank name; both blank names are invalid. Roles require a nonempty normalized array of strings. Invalid JSON shapes, field types and blank/whitespace/negative/non-finite credit limits refuse the entire patch with 400 before writes or cache/audit changes; send null to clear creditLimit. The canonical creditLimit wire contract remains decimal string/null; previously accepted finite nonnegative JSON numbers retain runtime compatibility without widening the published schema.

Company fields, changed role relations and required active/invited portal membership suspension on customer-role removal commit in one guarded PostgreSQL transaction. A notes-only edit does not rewrite unchanged roles or memberships. Cache publication follows commit; failure rolls back writes and publishes no candidate. Overlapping PATCH requests for one tenant/company perform merge, commit and cache publication sequentially; rejection releases the next operation.

GET /companies/{id} equals /companies/{id}/workspace; public detail remains /api/v1/companies/{id}. Fresh detail/PATCH enforce tenant scope and current manager assignment for restricted roles; inaccessible IDs return 404. Detail and PATCH responses expose sales/procurement/balances only with their separate read permissions. Query q includes notes under existing case/diacritic/German normalization while retaining tenant, assignment, role and E2E filters; no separate alias entity is introduced.

Public PATCH retains the required Idempotency-Key and raw request-body fingerprint. A completed replay returns its stored domain snapshot with idempotentReplay true and projects aggregates using current permissions. It neither refetches the company nor repeats the mutation and does not establish current assignment: it is the same actor/tenant's historical receipt. A different raw body with that key returns 409.
## Routine Operational Mutations

Routine MCP mutations use stable IDs and the same application services as the web UI:

- `POST /api/v1/companies` creates a company from explicitly confirmed data; the agent must call `resolve_company` first to avoid a duplicate;
- `PATCH /api/v1/companies/{id}` changes only explicitly supplied fields and preserves the rest of the company card;
- `PATCH /api/v1/tasks/{id}` updates supported human task fields; AI executor identity fields are forbidden;
- `POST /api/v1/inbox/{threadId}/outcome` records a confirmed `no_action_required` with the current version and `Idempotency-Key`; protected human/business work is refused and the source mailbox is untouched;
- `POST /api/v1/quotations/from-rfq/{rfqId}` returns an existing linked quotation, or creates one after a complete supplier award; fresh creation without verified supplier pricing returns `QUOTATION_PRICING_BASIS_REQUIRED` and creates nothing;
- `POST /api/v1/quotations` creates a quotation only from explicit customer-facing prices: every structured line needs a positive `unitPrice`, or document mode needs a positive `totalAmount`; the server never estimates a missing price;
- `POST /api/v1/quotations/{id}/request-approval` requires `revisionId`, `revisionNo`, and `revisionSnapshotHash`;
- `POST /api/v1/quotations/{id}/approve` and `/reject-approval` require the exact requested `revisionId` and `revisionNo`.
- `POST /api/v1/procurement/demand-groups/{demandGroupId}/inquiries` creates supplier inquiry drafts for selected `demandItemIds`; MCP exposes this as `create_sales_order_demand_inquiries`, paired with the read tool `get_sales_order_demand_eligible_suppliers`.

Staff `POST /companies` and `PATCH /companies/{id}`, their public `/api/v1` equivalents, and MCP `create_company` / `update_company` accept an `addresses` array. Each item requires the strings `addressType`, `line1`, `city`, and `countryCode`. The optional strings `line2` and `postalCode` preserve apartment details and leading zeros. To add or edit an address, read the company, edit its list and PATCH the complete list. Omitting `addresses` preserves it and `[]` clears it. Invalid address fields return HTTP 400 and reject the entire write.

MCP creates and updates companies through `create_company` and `update_company`. Both require `confirmed=true`; `update_company` accepts a stable company id and patch fields, so omitted values are not cleared. The explicitly confirmed quotation tools remain `confirm_quotation_from_awarded_rfq` and `confirm_quotation`. The old `prepare_quotation_from_rfq` tool is removed because its name concealed a persistent side effect.

The business mutations listed above require `Idempotency-Key`. For demand inquiry creation the MCP schema requires the key explicitly and never generates it silently. The server serializes concurrent submissions for both the authenticated actor/key and the demand group with transaction-scoped advisory locks. Retrying the same normalized request with the same key returns the stored result; reusing that key with a different demand group or payload returns `409 IDEMPOTENCY_CONFLICT`. A different key cannot start a competing cycle while any inquiry in the group is still outside `answered`, `partially_answered`, `closed`, or `cancelled`: the server returns `409 DEMAND_ALREADY_ROUTED`. After every inquiry in the previous cycle reaches one of those terminal states, a later cycle may source the remaining outstanding demand. Permissions, revision fences, validation, audit, and tenant scope are evaluated by the same services used by the web application. If the user supplied free text rather than a stable entity/revision ID, resolve or clarify first; do not guess.

## Creating A Catalog Product Through The Application API

The authenticated application endpoint is `POST /products` (web proxy: `POST /api/proxy/products`), with `products.write`. It returns HTTP 201 and the existing `ProductWorkspace`, including `product.id`. The web form uses `POST /api/products` and maps this response to `productId`. This capability does not add `POST /api/v1/products` or an MCP product-create tool, and the application endpoint does not provide an idempotency replay contract.

```json
{"internalCode":"SKU-001","defaultName":"Test product","baseUom":"pcs","isActive":true}
```

The short equivalent is `{"code":"SKU-001","name":"Test product","uom":"pcs","isActive":true}`. Name and UOM must be non-blank strings; `isActive` must be boolean. Code is optional and may be empty. Code is trimmed and uppercased; name is trimmed; UOM is trimmed and lowercased. Both names of a field may be supplied if their normalized values agree; a conflicting pair returns HTTP 400 naming the field.

`brand`, `manufacturer`, `category`, and `description` are optional strings; omitted or null values become empty strings. `manufacturerPartNumber` is an optional string or null. Optional `tracksSerial` and `tracksBatch` must be boolean and default to false. Invalid bodies or field types return HTTP 400 before persistence, cache publication, or a success audit. Tenant isolation and write permissions remain enforced. Active products are eligible for Direct Sales Order selection; inactive products cannot be used to create a direct order.

## How The AI Should Resolve Entities Before Mutating

If the user says "create an RFQ for Kestrel", the agent should not guess the company id. It should first call a resolver:

- `POST /api/v1/entities/resolve/company`
- `POST /api/v1/entities/resolve/contact`
- `POST /api/v1/entities/resolve/product`

Possible results:

- `exact` - continue with the resolved id.
- `ambiguous` - show `candidates` to the user and ask which one they mean.
- `not_found` - tell the user the entity does not exist and ask whether to create it.

For example, if the user typed `Kestrelb` and the database has `Kestrel Technology`, the API should return `AMBIGUOUS_MATCH` with candidates, and the AI should ask the user to confirm the intended company.

## Creating RFQs

There are two safe flows.

### Free-text AI Workflow

When the user gives a natural-language instruction, use the confirm-first endpoints:

1. `POST /api/v1/actions/rfqs/prepare` returns a plan, resolved entities, ambiguities, and `needs_confirmation` or `needs_clarification`.
2. The AI shows the result to the user.
3. After explicit approval, the AI calls `POST /api/v1/actions/rfqs/confirm` with `confirmed=true`.
4. Always send `Idempotency-Key` on confirm.

`prepare` does not create data. This matters when the company is missing, the match is ambiguous, or required fields are incomplete.

### Deterministic REST Workflow

Use direct creation only when the script already has the stable current-tenant IDs needed for the reviewed intake. If company, contact, product, ownership, quantity, or unit is uncertain, use `actions/rfqs/prepare` first; clarification creates no partial RFQ.

```http
POST /api/v1/rfqs
Idempotency-Key: <stable-unique-key>
Authorization: Bearer tpl_pat_...
Content-Type: application/json
```

```json
{
  "requesterCompanyId": "11111111-1111-4111-8111-111111111111",
  "requesterContactId": "22222222-2222-4222-8222-222222222222",
  "responsibleUserId": "33333333-3333-4333-8333-333333333333",
  "responsibleRoleCode": "sales_manager",
  "nextAction": "Confirm the requested grade and start supplier sourcing",
  "notes": "Customer phone call on 2026-07-11; requested a written quotation",
  "lines": [
    {
      "requestedText": "CNMG 120408 carbide insert, grade 4325",
      "productId": "44444444-4444-4444-8444-444444444444",
      "quantity": 100,
      "uom": "pcs"
    }
  ]
}
```

The server resolves every supplied company, contact, product, user, and role inside the authenticated tenant. A contact may be supplied by `requesterContactId`, exact name, and/or email; when several fields are supplied, all of them must identify one contact in the selected company. A missing or ambiguous contact returns `CONTACT_NOT_FOUND` or `AMBIGUOUS_CONTACT` without creating an RFQ. Other missing, mismatched, or foreign-tenant references also return structured clarification and do not create an RFQ. The authenticated user and their first assigned role are used only when the optional responsible-user fields are omitted.

For updates use:

- `PATCH /api/v1/rfqs/{id}`
- `PATCH /api/v1/rfqs/{id}/status`

Send `Idempotency-Key` on business mutations whose contract requires it. Advisory extraction and typed policy writes use the separate generation/hash recovery contract below, without an idempotency-ledger replay guarantee. For mutations handled by the standard public API idempotency ledger, generate one UUID per intentional business submission and preserve it only for retries of that submission; never derive it from request content. Retrying the same request with the same key returns the stored result; reusing the same key with a different body/path returns `409 IDEMPOTENCY_KEY_REUSED`. A reservation whose operation is still running, or whose outcome is unknown (crash, timeout, unexpected error), keeps the key and returns `409 IDEMPOTENCY_KEY_IN_PROGRESS`: check the resource instead of repeating the mutation with a new key. A rejection that provably happened before any write or external effect (input validation, permission, missing object, version conflict found before the write) releases the reservation, so the same key returns the real error again and can be reused after correcting the request. Mutations with specialized idempotency behavior, including demand inquiry sourcing, document their exact replay and conflict semantics in their workflow section above.

### Portal RFQ Workflow

Portal AI does not choose a company: the company comes from the portal membership. To create an RFQ, call:

```http
POST /portal/api/v1/rfqs
Idempotency-Key: <stable-unique-key>
Authorization: Bearer tpl_portal_pat_...
Content-Type: application/json
```

```json
{
  "notes": "Created by external portal AI",
  "lines": [
    {
      "requestedText": "DHP486 drill",
      "quantity": 2,
      "uomCode": "pcs"
    }
  ]
}
```

If `canPlaceOrders` is disabled for the portal membership, the API returns `403` and the AI should tell the user to contact the supplier.

### Portal Quotation Decision Workflow

Portal quotation decisions use the exact quotation currently visible to the membership:

```http
POST /portal/api/v1/quotations/{id}/accept
Idempotency-Key: <stable-unique-key>
Authorization: Bearer tpl_portal_pat_...
Content-Type: application/json
```

Use `/decline` with optional `{ "reason": "..." }` or `/discuss` with required `{ "message": "..." }`. Generate one key per intentional decision and preserve it only for retries of that decision. A replay returns the original result; the same key with a different path or body returns `409`. Acceptance creates at most one sales order from the exact accepted revision and persists the legal acceptance with that conversion.

Portal data is read-only outside RFQ creation and quotation decisions. Customer delivery confirmation and supplier self-service are disabled in the reference release. `PORTAL_CAPABILITY_DISABLED` means the agent must explain the boundary and continue through email or another configured channel; it must not invent an alternate mutation.

## Purchase Order Detail

Use `GET /api/v1/purchase-orders/{id}` with `purchase_order.read` for external clients. Internal requests, including the purchase-order UI, use `GET /purchase-orders/{id}/workspace`. Both return the existing current workspace projection: `purchaseOrder` with status/revision, normalized `lines`, `controlledWork`, and the other workspace fields. Reading does not mutate PO, inventory, tasks or audit.

```http
GET /api/v1/purchase-orders/{id}
Authorization: Bearer <token>
```

For a valid ID, a tenant-owned PO returns 200; a missing or foreign-tenant PO returns 404. Missing authentication returns 401; an authenticated actor without `purchase_order.read` receives 403. The internal plain route `GET /purchase-orders/{id}` is unsupported and returns 404. It is not the public detail URL.

Refetch detail, receipt history and inventory after confirmation, reversal or cancellation. Reversal and cancellation are separate actions with different task outcomes; see the receipt contract below.

The purchase-order routes under `/api/v1` expose the current workspace for reading. The native tenant action `POST /purchase-orders/{id}/cancel` requires `purchase_order.write`, `tasks.write`, `Idempotency-Key` and `{ expectedRevision, reason }`. A supplier-confirmed operational PO is eligible before its first dispatch or receipt if its matching payable is still in its original state. Any receipt history, including a reversed receipt, blocks confirmed cancellation. Successful cancellation atomically closes the PO and the open payable, preserves the original and settled amounts, and records `obligation_cancelled` in the balance history. Refetch the workspace for the `cancelled` status and zero open payable. Use the same key and exact request to retry a lost response.

## Excel Purchase Receipt Reversal

These authenticated tenant REST routes use the same receipt service as the purchase-order UI; no dedicated MCP reversal tool is implied.

- `GET /purchase-orders/{id}/receipt-imports` requires `purchase_order.read` and `inventory.read`.
- `POST /purchase-orders/{id}/receipt-imports/{importId}/reverse` requires `purchase_order.read`, `purchase_order.write`, `inventory.read` and `inventory.write`, plus `Idempotency-Key`.

History returns `{ purchaseOrderId, purchaseOrderNo, revision, stateToken, imports }`. Each applied import contains `importId`, `fileName`, `attachmentId`, `appliedAt`, nullable `appliedByUserId`, Decimal-string `appliedQuantity`, `appliedRows`, `movements`, nullable `reversal`, and `isLatestUnreversed`. A source movement contains `id`, `movementNo`, nullable `purchaseOrderLineId`, `productId`, `productName`, Decimal-string `quantity`, `uom`, nullable `serialNumber` and `batchNumber`. Reversal evidence contains `id`, `reversedAt`, `reason`, `actorUserId` and `compensationMovementIds`.

Read history, select the latest unreversed import, obtain explicit confirmation for the entire named workbook and quantity, and submit:

```http
POST /purchase-orders/{id}/receipt-imports/{importId}/reverse
Authorization: Bearer <tenant-token>
Idempotency-Key: <one-UUID-for-this-submission>
Content-Type: application/json
```

```json
{
  "reason": "The wrong receipt workbook was applied",
  "expectedRevision": 3,
  "expectedStateToken": "<stateToken-from-fresh-history>"
}
```

Keep the same key and exact request across retries of an uncertain response. A changed subject/request with that key returns `409 IDEMPOTENCY_KEY_REUSED`. A repeated committed reversal returns its stored result with `replayed: true`; the source import can be compensated only once.

The result contains `reversalId`, `importId`, `purchaseOrderId`, `purchaseOrderNo`, `status: "reversed"`, `replayed`, `reason`, `reversedAt`, `compensationMovementIds`, `purchaseOrder` and `stock`. `purchaseOrder` contains `status`, `nextAction`, `revision`, `stateToken` and `lines: [{ id, receivedQuantity: string }]`. `stock` contains `{ productId, serialNumber, batchNumber, onHandQuantity, reservedQuantity, availableQuantity }`, with Decimal-string quantities. A replay's PO/stock values are the historical committed response. Always refetch history, `/purchase-orders/{id}/workspace`, permissions and `/inventory-movements/workspace` before reporting current values or attempting another action.

Only whole Excel imports are supported, in reverse application order. Original movements/workbook/application evidence remain retained; preview/confirm of the same source stays deduplicated even after reversal and exposes separate reversal evidence. A corrected intentional receipt uses a distinct corrected workbook. Latest-import eligibility does not establish safe stock withdrawal: the transaction rechecks aggregate free stock, exact identities, allocation/depletion and compatible PO state under shared locks. The last reversal restores a recorded or verified non-receipt baseline; missing or contradictory legacy evidence is not guessed.

Errors: invalid request → `400 PO_RECEIPT_REVERSAL_INVALID_REQUEST`; inaccessible PO/import → `404`; missing permissions → `403`; `409` codes are `PO_RECEIPT_STATE_CHANGED`, `PO_RECEIPT_REVERSAL_LIFO_REQUIRED`, `PO_RECEIPT_SOURCE_INVALID`, `PO_RECEIPT_BASELINE_UNKNOWN`, `PO_RECEIPT_STOCK_UNAVAILABLE`, `PO_RECEIPT_WORKFLOW_CONFLICT` and `IDEMPOTENCY_KEY_REUSED`. A state conflict requires fresh history and a new intentional submission; stock/source/baseline conflicts require reconciliation, never a generic adjustment to bypass the rejection. Failures leave persisted state unchanged.

Reversal restores the supported receipt baseline and preserves receipt history. That history blocks supplier-confirmed cancellation. When reversal restores an eligible `sent` PO without a payable intent, cancellation is a separate action using the freshly read revision, a reason and its own key.

## Structured Feedback

AI agents and scripts should branch on `code`, not on free-text messages:

- `COMPANY_ID_REQUIRED` - direct REST create requires `requesterCompanyId`; call a resolver first or use action prepare/confirm.
- `COMPANY_NOT_FOUND` - the company does not exist or is not visible to the token owner.
- `CONTACT_NOT_FOUND` - the supplied id, name, or email does not match a contact in the selected company.
- `AMBIGUOUS_CONTACT` - several contacts match the exact supplied fields; retry with `requesterContactId`.
- `AMBIGUOUS_MATCH` - show candidates to the user.
- `MISSING_PERMISSION` - the token owner lacks the required permission.
- `VALIDATION_ERROR` - fix the payload.
- `AI_IDENTITY_IMPERSONATION_FORBIDDEN` - the public/MCP task surface cannot assign an autonomous AI identity.
- `IDEMPOTENCY_KEY_REQUIRED` - generate a submission key before retry-safe mutation.
- `PORTAL_CAPABILITY_DISABLED` - the requested portal mutation is intentionally outside the reference release; continue through the configured communication channel.
- `CONFLICT` or `IDEMPOTENCY_KEY_REUSED` - the retry key or target state conflicts with a previous request.

Responses include `requestId`. Pass it to support/admins when investigating an incident.

## Not Supported In Phase 1.5

- Machine-to-machine OAuth through `client_credentials` or service-account grants. Interactive remote MCP uses authorization code with PKCE. A permanent agent can use a service account with a token instead; see the section above.
- Per-tool OAuth scopes. The `mcp:tools` grant is always intersected with the approving user's current permissions; developer PATs inherit that user's current permissions.
- Internal staff API/MCP for Toplegen employees (`/internal`) is left for v2.
- Dangerous customer-visible operations without a dedicated policy and confirmation layer.

If an external AI needs narrower access but works through a person's OAuth connection, create a separate human integration user with a minimal role and approve the connection while signed in as that account. If no person is in the chain, use a service account.

U4 native PO/shipment foundation adds sourced/external_document/external_history origin. Source offer/SO may be absent and productId=null explicitly means unmatched. Either history marker denies operational and linked mutations; generic legacy status cannot activate an external PO. External amounts use the native PO currency. Supplier/shipment intake routes are not introduced by this foundation. Evidence: tasks/verification/2026-10-08-feat136-u4.md.

U5 supplier intake: POST /purchase-orders/external-document-import/preview; GET /purchase-orders/external-document-import/preview/:previewId; POST /purchase-orders/external-document-import/apply. Preview/lookup require purchase_order.read; apply requires purchase_order.write and service read admission. Multipart apply carries payload JSON {previewId,previewHash,acknowledgedLineIds}, files and ordered fileIds JSON plus mandatory Idempotency-Key. Ready receipt replay/lookup needs no second file write. issued/historical/unknown assessment is explicit; unknown blocks apply. Current source, bytes, metadata and permissions are revalidated. Import sends no mail and produces no confirmation/AP/payment/stock; archival native PO is read-only. Contract: docs/EXTERNAL_DOCUMENT_INTAKE.ru.md; scoped proof: tasks/verification/2026-10-08-feat136-u5.md.

U6 incoming intake: POST /shipments/external-document-import/preview; GET /shipments/external-document-import/preview/:previewId; POST /shipments/external-document-import/apply. Preview/lookup require shipment.read; apply requires shipment.write and service read admission. Apply uses the reviewed preview/hash, acknowledgedLineIds, exact multipart files/fileIds and Idempotency-Key under the shared external-document protocol. active/historical/unknown is explicit; unknown blocks apply. Each selected pair names an actual purchaseOrderId/sourceLineId; intake never enables ordinary default-all. Ready receipts include every native leg and original. Contract: docs/EXTERNAL_INBOUND_INTAKE.ru.md; actual scoped proof: tasks/verification/2026-10-08-feat136-u6.md.

## Advisory Email Extraction And Matching Policy

| Public route | Tenant MCP tool | Permissions |
|---|---|---|
| GET /api/v1/inbox/{threadId}/messages/{messageId}/extraction | inbox_extraction_get | inbox.read + products.read |
| POST same extraction path | inbox_extraction_run | inbox.write + ai.use + products.read |
| GET /api/v1/settings/email-extraction | email_extraction_settings_get | settings.read |
| PATCH same settings path | email_extraction_settings_update | settings.manage |

These routes reuse the Inbox parser/services and current mailbox, tenant and canonical visibility. Portal mode exposes none of these tools. MCP writes require `confirmed:true`. GET and unchanged completed POST reuse perform no paid work and preserve saved IDs, including when rerank:true is supplied on reuse. A new run can incur extraction/OCR cost; optional `rerank:true` explicitly permits an additional paid ranking call and is never enabled by omission. POST is limited to10 requests per600000ms. No tool selects, links or creates a product/company/business record; durable review is documented below.

Initial POST accepts `{}` or optional boolean `rerank`. Deliberate refresh requires `{mode:"refresh_sources",expectedGeneration,expectedSourceHash,rerank?}` with a safe nonnegative integer and canonical64-character lowercase SHA256. Incomplete/extra fields reject. Source and matching staleness are separate. Sender proposals require current companies.read and canonical visibility; domain evidence identifies no contact. Legacy optional matching metadata remains readable. Unknown/partial rerank usage and nullable cost never mean zero.

Policy GET returns `{schemaVersion:1,revision,confidenceThreshold,falseSkuPatterns,policyHash,patternsHash}`. PATCH replaces `{expectedPolicyHash,confidenceThreshold,falseSkuPatterns}`: finite0–1 threshold, at most50 literals,1–160 normalized Unicode code points each and8000 total. Server normalization is NFC/trim/lower/NFC/deduplication; patterns are literal text, never regex. CAS conflict is409 EMAIL_EXTRACTION_POLICY_CONFLICT; unavailable/corrupt policy is503 EMAIL_EXTRACTION_POLICY_UNAVAILABLE. Saving changes no provider configuration and launches no AI work.

Neither write promises Idempotency-Key replay or exactly-once billing. On409 or lost acknowledgement, preserve the intended draft and call the corresponding canonical GET before deciding another intentional action. Do not blindly replay POST/PATCH or automatically refresh. MCP unknown transport outcome returns isError with WRITE_ACKNOWLEDGEMENT_UNKNOWN, outcome:"uncertain" and the exact recovery GET/tool; one write was attempted, with no automatic retry. HTTP errors preserve status/payload. Executable schemas are in /api/v1/openapi.json. Local proof: tasks/verification/2026-10-11-feat066-candidates-u6.md; live quality/billing, release and originator acceptance are separate.

## Durable email review through API/MCP

| Public route | Tenant MCP tool | Permissions |
|---|---|---|
| GET /api/v1/inbox/{threadId}/messages/{messageId}/extraction/review | inbox_extraction_review_get | inbox.read + products.read |
| POST the same review path | inbox_extraction_review_update | the same + inbox.write |

These are the same originals, decisions, proposals, history and quality used by Inbox. Reading and manual review require no ai.use and call no model. Current tenant/mailbox authority is rechecked; company information additionally requires companies.read and current visibility. Portal credentials and portal MCP cannot access this surface. Review creates no Product/Company or business document.

GET accepts generation, beforeRevision, beforeGeneration, limit and operationId. Executable bounds and strict shapes live at /api/v1/openapi.json; extra/repeated selectors reject. An unavailable current generation still exposes authorized retained generations and operation recovery. Withheld counterparty state contains only status:withheld and reason:current_company_access_required; a withheld operation receipt contains only status:withheld.

POST accepts one strict command with operationId, source/generation/revision fences and relevant item/proposal/sender revisions. MCP also requires confirmed:true. Preserve the exact UUID and payload before sending. HTTP201 returns the saved result;403/409/503 retain their error payload. After a lost acknowledgement or WRITE_ACKNOWLEDGEMENT_UNKNOWN, first GET using the same operationId. not_observed is not proof of rollback. Retry only deliberately with the same UUID and body; changed source/revisions/intent require a new explicit decision. MCP attempts one write without automatic retry.

Actual local auth/HTTP/SDK/PostgreSQL evidence: [U4 receipt](../tasks/verification/2026-10-12-feat066-reviewed-u4.md). Whole-wave release and originator acceptance remain separate.

DCR accepts explicit `application_type` values `native` and `web`. Native redirect URIs retain the HTTPS/HTTP-loopback policy; explicit web registrations require HTTPS and reject loopback. Omission preserves the existing redirect policy, never downgrades the immutable refresh profile. Metadata advertises authorization-response `iss`, which is returned on approved and denied consent redirects. Validate it before exchanging the code.

### Explicit legacy connection transition (FEAT-130, current wave)

Settings → API tokens shows each personal AI connection's mode and non-secret connection ID. Legacy mode needs reconnection; the updated mode uses rotation. Missing or unknown policy is not migration success. Matching names, last-use dates or the presence of a new row do not prove that one connection replaces another.

1. In the external application, create a new client registration for the same MCP URL. Reconsenting an old client ID retains legacy mode; ask that application's administrator for a new registration if it reuses the existing one.
2. Sign in and consent. Confirm that the new connection is shown in updated mode.
3. Perform a safe read from the external application through the new connection.
4. Only then separately disconnect the old connection, checking its exact ID in the confirmation. Until disconnected it continues under its existing expiry and permissions.

The screen does not automatically register, pair or revoke connections. Unknown mode needs clarification, not inferred success. This UI is independently accepted; wave release remains pending.
## Narrow customer reads — candidate 2026-11-04

Independent acceptance and production release are tracked separately. The generated API map records exact route guards after integration.

| GET /api/v1 | Permissions | Result boundary |
|---|---|---|
| `tasks/assignees` | tasks.read | Active tenant people: id, displayName and roles only. Existing POST tasks uses the selected ID/role; no automatic routing. |
| `companies/:id/customer-documents` | companies.read + sales_order.read | Allowed iCount invoice/receipt/credit/proforma kinds for a visible customer-role CRM company, document cancellation/payment/remaining/paid and cancellation references. No rawJSON/providerURL or supplier documents. |
| `companies/:id/customer-balances` | companies.read + sales_order.read | Native receivable/advance_received ledger without sourcePO: currency totals, entries and payment events, source=toplegen_balance_ledger. Additive externalStatement is a separate period-scoped iCount summary in provider_base with unknown ISO currency; native AR is neither compared nor changed. A human also needs balances.read. |
| `shipments/:id/documents`, `shipments/:id/documents/:documentId/pdf` | shipment.read + sales_order.read + companies.read; humans also need dashboard.read | Native shipment invoice/packing_list/consignment_note/cmr/air_waybill/bill_of_lading PDF plus separately classified existing invoices of its current SO in relatedOrderDocuments. Tenant-owned outbound sourced operational customer SO only; exact hash/size/render provenance rechecked. Draft/cancelled/historical/unlinked/inbound, raw attachments, HTML and provider URLs are denied. |

`externalStatement` requires the current unique exact binding of the visible customer company `(tenantId, externalSource=icount, externalId=canonical client ID)`, with no name/VAT/supplier fallback. It uses the latest document-sync attempt, including failed/running attempts, without substituting an older success. Mixed customer/supplier companies qualify only through this client binding; ambiguous/invalid bindings do not expose a statement. No binding or attempt returns `null`; missing/legacy/malformed child reports preserve unavailable/incomplete/unknown facts, never zero. Only that client's period/observation window, opening/source/computed totals, counts/hash/outcome/reasons and receipt state are projected. Raw entries/payload/free text, global customer counts and other-company summaries are absent. `currencyCode=null`, unit `provider_base`, `nativeLedgerCompared=false`; external closing is not native AR, and an exact shared as-of across provider calls is not established. The scrubber exception preserves only literal false at exactly `root.externalStatement.nativeLedgerCompared`; it permits no true or alternative financial payload.

`relatedOrderDocuments={scope:"sales_order",sourceSalesOrderId,shipmentCoverage:"unknown",items}` covers the entire order. For a partial shipment it does not allocate invoice quantities or amounts. Items reuse `/shipments/:id/documents/:documentId/pdf`. Listing/download recheck current customer, seller, lines and all populated party roles against the same canonical customer; nonempty notes, a separate buying party, unknown layout, stale identity or parent relink cause unavailable/404. Downloads return exact stored native PDF bytes, without generation or recalculation. Positive native generation was proved in RU; default EN/HE invoice templates are absent, and availability in those languages is not promised. An empty list does not establish that no other document exists; an allowed invoice does not establish a complete customs/legal package.

Existing public direct-trade list/detail routes expose explicit customer fields: number, customer, status/mode, manual trackingStage, expectedArrivalDate, customer sale, carrier/tracking and dates. Service accounts receive `customerPayment.status = "unknown"` for every trade. Its reason is `direct_trade_payment_not_disclosed` (formerly `direct_trade_payment_not_recorded`). Clients should branch on the status. The projection withholds internal payment amounts, bank details, allocation and even the existence of payments. FEAT-152 payment coverage remains partial. Supplier/purchase/margin/notes/source IDs are absent. Search covers recordNo/customerCompanyName/saleReference/trackingRef only; hidden-field matches cannot leak through search. Native max200 and continuation apply.

Oleg approved commission visibility: commissionPct/commissionAmount/commissionSplit remain available only in allowed customer sales-order/list objects. The interceptor still denies arbitrary nested financial payloads.

Service-account token Copy reports success only after clipboard write; unavailable clipboard selects the complete one-time token for explicit manual copying. No real tokens are logged. Startup/hourly scans create durable in-app administrator warnings at30/7 days, avoid repeat after acknowledgement/restart and clean up revoked/expired/inactive warnings. Existing disabled notification rules remain disabled.


Integrated TRD cost contract: native/public human queries and native global search apply pricing.cost.read to q/count as well as output, so a hidden purchase goods/total amount cannot identify matching IDs or totals. Visible sale amounts and permitted native supplier/reference text remain searchable. Service search always stays customer-only even with cost permission; client flags cannot widen it. Purchase amounts in responses may be null; the separate response-line schema allows number|null for purchaseUnitPrice. CreateDirectTradeRecordRequest keeps numeric-only purchaseUnitPrice with minimum0; saleUnitPrice, required fields and other input constraints are unchanged. A null response does not authorize writing a null purchase price.

### Direct trade framework contracts

Use a staff PAT with `companies.read` and `purchase_order.write` to select an existing CRM contract. `GET /api/v1/trade-contracts/eligible` accepts `supplierCompanyId` and/or `customerCompanyId`. Purchase contracts match the supplier, sales contracts the customer. New links require an active contract within its UTC validity dates. `GET /api/v1/trade-contracts/:id/eligible-shipments` returns physical shipments with the matching source PO supplier or SO customer and requires `shipment.read`.

Include `contractId` and optional `shipmentIds` in the direct trade create request. For a saved trade, send `PATCH /api/v1/trade-contracts/trades/:id/link` with `contractId`, optional `shipmentIds` and the exact `expectedUpdatedAt` from its detail response. The operation appends shipment associations. Repeating existing links is a no-op. A different contract, stale revision, voided trade or ineligible party is refused. Contract termination retains prior links.

Read `GET /api/v1/trade-contracts/:id/trades` with `companies.read` and `purchase_order.read`, or `GET /api/v1/trade-contracts/:id/shipments` with `companies.read` and `shipment.read`. Each shipment appears once across all linked trades. For each list, pass `limit` (up to 200) and follow `nextOffset` until null. The MCP tools are `list_eligible_trade_contracts`, `list_eligible_contract_shipments`, `create_direct_trade_record`, `link_direct_trade_contract` and `list_contract_documents`.

### Supplier response with quantity tiers

An authorized staff token can submit an attested manual supplier response at `POST /api/v1/supplier-inquiries/{id}/manual-responses` with `Idempotency-Key`. The equivalent MCP tool is `record_manual_supplier_response`. The command records a response for review. It requires the native Inbox, procurement and task write permissions. Viewing the price grid requires both cost and supplier-terms read permissions.

For a quoted line, send the currency, quantity and validity with an optional `priceSchedule`. Use decimal strings for thresholds and prices. Each threshold is inclusive. `{"mode":"all_units","tiers":[{"fromQuantity":"1","unitPrice":"12.50"},{"fromQuantity":"20","unitPrice":"11.00"}]}` yields USD 220.00 at twenty units. With `graduated`, nineteen units use the first price and the twentieth uses the second, totaling USD 248.50. The line's optional scalar unit price must match its first band. The OpenAPI operation describes the full attestation and line fields.
