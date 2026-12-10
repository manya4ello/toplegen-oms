<!-- SYNC: When updating this file, also update MANUAL.ru.md and MANUAL.he.md -->
<!-- Languages: [RU](MANUAL.ru.md) | **EN** | [HE](MANUAL.he.md) -->

# Toplegen — User Manual

> Version: single-company reference · July 15, 2026

---

## Table of Contents

1. [First Access to an Installation](#1-first-access-to-an-installation)
2. [Onboarding Wizard](#2-onboarding-wizard)
3. [Installation Mode](#3-installation-mode)
4. [Logging In](#4-logging-in)
5. [Dashboard](#5-dashboard)
6. [My Tasks compatibility route](#6-my-tasks-compatibility-route)
6a. [Controlled Work — My Work](#6a-controlled-work--my-work)
7. [CRM — Companies](#7-crm--companies)
8. [Incoming Messages — Inbox](#8-incoming-messages--inbox)
9. [Customer Requests — RFQ](#9-customer-requests--rfq)
10. [Quotations](#10-quotations)
11. [Sales Orders](#11-sales-orders)
12. [Procurement](#12-procurement)
13. [Shipments](#13-shipments)
14. [Inventory](#14-inventory)
15. [Balances — AR/AP](#15-balances--arap)
16. [Trial Shipments — Trials](#16-trial-shipments--trials)
17. [Claims](#17-claims)
18. [Reports](#18-reports)
19. [Supplier Price Lists](#19-supplier-price-lists)
20. [Documents](#20-documents)
21. [System Settings](#21-system-settings)
22. [AI Agent](#22-ai-agent)
23. [Client Portal](#23-client-portal)

---

## 1. First Access to an Installation

Each production Toplegen installation serves one organization. The installation operator creates the organization and initial administrator from protected runtime configuration. Public `/register` is unavailable.

Ask your administrator for the installation URL, login, and initial or temporary password. Other employees join through invitations sent from **Settings → Users**.

---

## 2. Onboarding Wizard

Path: `/onboarding`

The onboarding wizard opens on first login when organization setup is incomplete. Until it is completed, `/app/*` pages redirect back to `/onboarding`.

### Wizard steps

**Step 1 — Company settings**
- Company name, country, base currency
- Upload a logo (displayed in documents and the interface)

**Step 2 — Invite your team**
- Add first users: name, login, password, role
- This step can be skipped — users can be added later at `/app/settings/users`

**Step 3 — Done**
- Wizard is complete, redirected to the dashboard

Once the wizard is finished, it no longer appears. Company settings can be updated at `/app/settings/company`.

---

## 3. Installation Mode

The organization runs as `self_hosted` with `active` status. Trial expiry, HTTP 402 subscription blocking, `/subscription-expired`, and automatic subscription-based data deletion do not apply.

The installation operator is responsible for availability, backups, and upgrades. Contact your organization administrator if the system is unavailable.

---

## 4. Logging In

Open your browser and navigate to the system URL (e.g., `https://portal.brightline.ru`).

For the reference Delta installation, you can open `https://toplegen.com` and choose **Sign In**. The public site sends employees to `https://northwind.toplegen.com/login`. **Customer Portal** is a separate sign-in area for external customers.

Enter the **username** and **password** provided by your administrator, then click **Sign In**.

After your first login, the system may prompt you to complete an onboarding wizard (company setup, user invitations). You can skip it and return later via Settings.

---

## 5. Dashboard

The system's home page. Provides an overview of all modules: recent companies, open RFQs, orders, procurement activity, inventory levels, and alerts.

Use the button at the top of the side navigation to collapse it. When expanded, long labels are truncated inside the column and the full label is available on hover; notification badges do not overlap the workspace.

**Dashboard cards:**

| Card | What it shows |
|---|---|
| Companies | The 2 most recent counterparties, with an Open button |
| Products | The 2 most recent items from the catalog |
| Inbox | New incoming messages |
| RFQs | Open customer requests |
| Quotations | Active quotations |
| Sales Orders | Current orders |
| Procurement | Unsourced demand, offers awaiting selection |
| Shipments | Active shipments |
| Inventory | Recent stock movements |
| Balances | Total AR/AP position |
| Alerts | Critical and important notifications |
| My Work | Link to the task panel |
| Users / Roles | User management |
| Notifications | Notification rules |
| Approval Rules | Minimum margin thresholds and price approval settings |
| Pricing Rules | Markup configuration |
| Currency Rates | Currency rate management |
| Company | Company details and registration info |
| Document Templates | Quotation and specification templates |
| Data Import | Excel import + iCount sync |
| QB Export | QuickBooks export |

---

## 6. My Tasks compatibility route

Path: `/app/my-tasks`.

This legacy link now redirects to `/app/my-work?scope=mine`. There is no second task queue: both manual and system-originated work use the same authoritative `Task` record.

---

## 6a. Controlled Work — My Work

Path: `/app/my-work`.

**My Work** is the single operational register. Each row identifies the stable responsible role, current assignee/executor, next action, waiting context, source, due date, exception signals, and linked business object. Alerts are signals linked to a task; they do not create a competing queue.

When a task originates from intake, **Intake trace** links back to the durable capture, classification, ambiguity/failure, and operational links. It is source evidence for the task, not a second backlog.

### Creating controlled work

Click **New task** and provide at least:

| Field | Description |
|---|---|
| **Title** | Clear outcome or action |
| **Assignee** | Current responsible person |
| **Responsible role** | Stable role that owns the outcome; changing a human/AI/hybrid executor does not change it |
| **Next action** | Concrete action required to advance the work |
| **Process** | Business process such as sales, procurement, logistics, or finance |
| **Source** | Where the work came from, with an optional source reference |

Priority, due/stale dates, company, notes, and exception reason add operational context. Linked entity panels may prefill the source and entity reference.

### Status rules

| Status | Meaning |
|---|---|
| **Open** | Ready for action |
| **In progress** | Actively being executed |
| **Waiting** | Blocked; a waiting party or explicit reason is required |
| **Done** | Completed after active execution |
| **Canceled** | Intentionally stopped |

A waiting task must be resumed before it can be completed. Legacy or alert-created work marked **Uncontrolled** cannot transition until a user activates it and supplies the missing responsibility, process, executor, and next action.

### Views, filters, and history

Use **My work** for tasks assigned to you. Users with `tasks.oversee` can switch to **All work**. Filters cover process, responsible role/person, company, state, waiting party, due range, exception, stale state, and text search. Overdue, stale, exception, and uncontrolled markers remain visible in the register.

Open a task to edit its controlled fields and inspect one history containing task events, handoffs and linked alerts. Handoffs record the role/person transfer and acceptance; the responsible role remains the business owner while the executor can be human, AI, or hybrid.

For routine completion of several tasks, select rows in **Open** or **In progress** and choose **Complete selected**. Confirmation preserves a separate history for every task. Waiting and uncontrolled/legacy tasks are not selectable; open them first to resume the work or activate control.

A date-only deadline remains due through the selected day and becomes overdue on the next day. A linked alert can be acknowledged only by a user with `tasks.write` who is the task assignee, creator, current executor, or has `tasks.oversee`.

---

## 7. CRM — Companies

Path: `/app/companies`

A unified registry of customers and suppliers. Each company has a dedicated record containing its full interaction history.

Select a sortable column heading to sort ascending, select it again for descending order, and a third time to restore the default order. Sorting applies to the complete server-side registry, not only the current page.

### Creating a Company

Click **+ New company** → fill in the name, type (client / supplier / both), country, and contact information.

### Company Record

- **Contacts** — add contact persons (name, position, email, phone)
- **Contracts** — the company's contracts: number, kind (with a customer / with a supplier), status, and files; see **Contracts** below for details
- **Files** — signed contracts, certificates and other files kept with this company: upload, download, delete. Uploading and deleting need the permission to edit companies; up to 25 MB per file
- **Accounting** — invoices and receipts synced from iCount (this tab used to be called Documents)
- **Activities** — interaction log: calls, meetings, emails, agreements
- **Quotations** — list of all quotations for this customer
- **Balances** — accounts receivable/payable for this company

### Contracts

Permission to read companies allows opening a contract of an authorized company and downloading its files, even without dashboard access. Creating, editing and managing files require permission to edit companies.

A contract is a separate record of the framework terms with the company, not just a file. The contract record holds:

- **Contract number** — as written on the paper
- **Kind** — with a customer or with a supplier
- **Signed on**, **Active from**, **Active until**
- **Ceiling amount** and **currency** (set together)
- **Notes**
- **Contract files** — scans and related documents

Besides the paper number, every contract also gets a system number such as `CTR-2026-0001` when it is created. It is issued once and never reused, even after the contract is voided.

The paper number cannot repeat within the same company: spacing and case are ignored, while hyphens and prefixes matter (`96-043-195` and `96043195` are different numbers). On a match, Toplegen does not create a second contract — it shows the existing one with a link to it.

Statuses: **Draft** → **Active** → **Closed**. **Active until** includes the selected UTC calendar day: a contract ending today remains active through that day, and the **Expired** marker appears from the next day only for **Active** contracts. Draft, closed, voided contracts and contracts without an end date have no expired marker. Expiry is not a separate stored status; selected calendar dates do not shift when the language or time zone changes.

**Void** is only for a contract entered by mistake. It requires a reason and is permanent. Files stay attached to the voided contract as evidence and become read-only — no new uploads, no deletes. Once voided, the paper number is free and can be entered again.

Creating and changing contracts needs the permission to edit companies; other users with access to the company can see contracts and download the files but cannot create or change them.

Global search shows a company and its contracts only when the user can read companies and has access to that company. Assigned-company restrictions also apply in search; hidden matches do not displace allowed results.

A company with at least one contract, in any status including voided, cannot be deleted.

Not available yet: linking orders to a contract and tracking how much of the ceiling amount has been used.

### Adding an Activity

Go to the **Activities** section → fill in the form → select the date, type (call, meeting, email, note, agreement, follow-up), a title, and optional body text → click **Add**.

### Communication Channels

The **Communication Channels** panel in the company record lets you configure messenger and email contacts for this client.

Each channel has:

| Field | Description |
|---|---|
| **Platform** | Telegram / WhatsApp / Max / Email |
| **Identifier** | Chat ID (Telegram), phone number (WhatsApp), email address |
| **Label** | Optional label: "Main buyer", "Logistics dept.", etc. |
| **Capabilities** | What can be sent via this channel (see below) |

**Capabilities:**

| Value | What is sent |
|---|---|
| Order status updates | Order status changes |
| RFQ replies | Replies to customer RFQs |
| Incoming RFQ requests | Incoming RFQ messages from the client |
| Payment reminders | Payment due reminders |
| General notifications | Other system notifications |

Use **Edit** / **Disable** / **Enable** / **Delete** to manage each channel. Inactive channels are retained but no notifications are sent through them.

---

## 8. Incoming Messages — Inbox

The three counters answer different questions: **Unread** means you have not opened the latest incoming message in Toplegen; **Untriaged** means no outcome has been recorded; **Action required** means you have an active task from that thread. Opening mail changes only your personal unread state and does not complete triage; a later inbound reply makes it unread again. After upgrade, retained historical mail does not become a fresh unread queue and is not sent to AI without the separate history opt-in. For noise, choose **No action required**; otherwise link existing work or create an RFQ. Classification tasks name the sender and subject, and **Open source thread** returns to the exact thread. The system title and next action are presented in the selected interface language, while the original sender and subject remain unchanged and recognizable.

Delayed sync is covered as well: mail persisted in Toplegen after you opened the thread becomes unread even when the provider supplied an older message timestamp.

Path: `/app/inbox`

A centralized inbound queue for email (Gmail or SMTP/IMAP), Telegram, MCP, portal, file, phone, and offline events.

The Inbox shows only threads belonging to the current user — messages received by the mailbox they have connected. Threads from other users are not visible.

Each employee connects their own mailbox under **My Profile → Email**. For shared team access to a single corporate address, multiple managers can connect the same mailbox via OAuth or SMTP — all of them will then see the incoming threads.

### Working with a message

- **Reply** — continue the conversation from an explicitly authorized mailbox.
- **Create or link business work** — link a company, RFQ, order, or other real work.
- **Waiting for information** — open the linked task and record what is expected from whom.
- **No action required** — remove noise from active work after explicit confirmation.

Attachments appear under the exact email message that carried them. Select the file name to download it. A file is not exposed as ready before its safety check completes, and download access follows the mailbox grant for that thread.

**Items in email** opens the saved analysis of that incoming message. **Detect items** explicitly starts AI analysis of its body and verified PDF-text, XLSX, CSV, TXT and newly received DOCX/legacy Word attachments. The panel shows the source filename, exact quote and coverage. Images, hidden/deleted text, fields and unsupported DOCX parts may remain unread: partial or unknown coverage requires checking the original. An empty result does not establish complete document coverage. **Analyze current sources** explicitly analyzes changed sources and may consume tokens; opening the panel or refreshing a saved result does not call the model. Readers without launch permission can inspect an authorized saved result. Scanned PDFs and PNG/JPEG/WebP can use OCR transcription: the panel explicitly labels its basis and uncertainty beside the source and quote. OCR can make additional paid AI requests; compare recognized text with the original. Current AI unavailability does not exclude an OCR request already made. After a temporary AI connection failure, rate limit or server error, the system can recover explicitly labelled SKU/MPN from already included text without another AI request. Other facts remain empty; check the literal quote against the original. Historical failed attachments are not automatically recovered. New binary `.doc` originals can be stored after clean malware checks and successful isolated conversion, including admissible empty/image-only documents. Unavailable conversion, encrypted or corrupt input is refused. Explicit analysis includes stored `.doc`: an item requires an exact quote wholly within original literal text. Converter image/note markers and separators cannot enter that quote. Word coverage is always unknown; empty/image-only input or conversion refusal gives an incomplete result. Word refusal does not start external OCR. Check the original.

All incoming messages are automatically added to the Inbox. RFQ conversion is review-first: ambiguous company, contact, product, quantity, or unit stays in clarification and creates no partial RFQ.

If an email requires no work, choose **No action required** and confirm. Toplegen may cancel only an untouched automatically created false task. Linked business records, completed tasks, accepted handoffs, and human activity are protected. Gmail, Microsoft, and IMAP source mailboxes are never changed.

### Manual intake and manager control

- **Inbox → Add manually** (`/app/inbox/manual`) is only for a call, meeting, or file that did not arrive automatically.
- **Reports → Intake control** (`/app/reports/intake-control`) contains the processing log, metrics, and snapshots for managers with `tasks.oversee`.
- **Historical noise cleanup** starts with exact eligible/protected counts and samples. The preview expires after 15 minutes; apply runs in resumable pages and rechecks every item. Production remains preview-only until the owner explicitly accepts that report.

**Processing quality** requires `tasks.oversee`. Unavailable and partial results are distinct from numeric zero, and each metric exposes its period, denominator, sample size, and source-event drilldown.

### Product and sender suggestions

Beside the quote, the panel distinguishes exact or fuzzy matches, ambiguity, insufficient evidence and suppression by a rule. Match confidence is separate from extracted-fact confidence. Retrieval may cover only part of the catalog. A suggestion does not select a product or create a document; review the company and contact separately. A domain match does not identify a contact.

Optional AI reranking requires a separate checkbox before running and is off by default. If saved matching is stale, a deliberate new analysis processes the whole message and can make new paid requests. Opening a result does not call the model. Unknown cost means cost information is unavailable. After a conflict or lost response the panel reads the saved result; it does not automatically resend the run.

Under **Settings → AI**, a separate panel sets a confidence threshold from 0 to 1 and literal false-SKU patterns: up to 50 text lines, 160 characters each and 8000 total. View requires settings-read permission; save requires settings-manage permission. A conflict or uncertain save keeps the draft: explicitly reload the settings, reapply the intended changes and save again.

### Email extraction through an external AI

A tenant MCP agent can read the same saved extraction, matching policy and manual-review history. Tools inbox_extraction_review_get/update use the same decisions and proposals as Inbox; updates require explicit confirmation and a preserved operation UUID. After a lost response, first read that UUID through GET, then deliberately retry the identical command if needed. Manual review calls no model and creates no document. Running analysis and changing the policy require explicit confirmation and the corresponding permissions; they create no products, companies or business documents. After a lost response, read the canonical saved state first. Detailed contract: [API/MCP](API_EXTERNAL_AI.en.md#advisory-email-extraction-and-matching-policy).

---

## 9. Customer Requests — RFQ

Path: `/app/rfqs`

An RFQ (Request for Quotation) is a customer's request to supply goods.

### Creating an RFQ

- From an inbox thread: click **Review and create RFQ**, resolve every clarification, then **Confirm and create RFQ**
- From a phone call: click **New RFQ** on the list page, keep Source set to Phone, and record the factual source note

Both paths require the customer company and contact, line descriptions and units, owner, responsible role, and next action. Add a due date, waiting context, prices, requested delivery, and attachments when applicable. The system creates the RFQ together with one controlled task and a durable source trace.

The draft and submission identity remain in the browser until the RFQ and attachments finish. After a validation, attachment, or network error, correct or retry the same draft; do not start a second submission. Email-origin RFQs expose **Open source thread**. An RFQ created through MCP displays **Source: MCP connection** instead of linking to an unrelated Inbox view.

### RFQ Record

Contains the requested line items (product name, quantity, target price). Each line can be enriched by linking it to a catalog product and specifying a supplier.

### Correcting the RFQ customer

Choose either the requester or the end customer in the RFQ correction action. Find the active CRM card by exact tax ID and check the selected company. A name without a CRM link is shown as unlinked. Review the impact on visible quotations and orders, enter the reason and confirm. The RFQ history records the correction. Changing the requester permanently closes portal access to the live RFQ, even if the original requester is later restored. Changing only the end customer leaves portal access as it was.

Existing documents retain their own details. The separate commercial routing command takes six company roles: `dealer` (intermediary), `endCustomer` (end user), `quoteRecipient` (company receiving the quotation), `buyerPayer` (buyer and payer), `shipTo` (delivery recipient), and `pricingParty` (company whose pricing terms apply). In a direct sale, the end customer receives the quote and pays. In a dealer sale the dealer does both. In the customer-quote/dealer-order scheme, the end customer receives the quote and the dealer pays.

### When the RFQ quantity is unknown

Leave the quantity blank when the buyer only asks for a price. The RFQ retains an unknown quantity, and an omitted unit defaults to `pcs`. A supplied quantity must be positive, at most 1,000,000,000, with up to four decimal places. Reports exclude unknown quantities from volume totals. A draft quotation can carry the unit price while its line amount and overall total are undetermined. Enter the confirmed quantity in the draft quotation row editor before issuing it to the customer.

### Creating a Quotation from an RFQ

Click **Create Quotation** → the system generates a draft quotation pre-populated with the RFQ lines.

### Sending an Email from the RFQ Page

Click **✉ Email** in the header → a compose form opens. The `[ref:RFQ-XXX]` marker is automatically appended to the subject line, so any client reply is linked to this RFQ in the Inbox. Requires a personal SMTP connection configured in Settings → Integrations.

---

## 10. Quotations

Path: `/app/quotations`

### Creating and Editing

A quotation is created from an RFQ or manually. Each quotation supports revisions — when prices are changed, a new revision is created while previous ones are preserved.

### Line Items

Each line contains: product, quantity, unit of measure, purchase price, markup, selling price, and margin (%). The system automatically applies configured pricing rules.

### Recalculating Prices

Click **Recalculate pricing** to apply the current markup rules.

### Approval

If a line item's margin falls below the minimum threshold (configured in **Approval Rules**), the quotation is sent for approval. Click **Request approval** → the responsible person receives a notification.

### Generating a Document

Click **Generate** → select the document type (Quotation / Specification) and language (RU / EN / HE) → a PDF is generated from the template using your company details.

### Sending to the Customer

Choose an explicitly authorized personal or organization sender, then click **Send**. Access to that exact mailbox is checked again immediately before delivery.

### Creating an Order

Once agreed, click **Create Sales Order** → a sales order is created.

---

## 11. Sales Orders

Path: `/app/sales-orders`

### Order Statuses

`draft` → `confirmed` → `in_progress` → `shipped` → `delivered` → `closed`

### Confirming an Order

Click **Confirm** to lock in the order. After confirmation, any price change requires a separate approval.

### Original Customer Order

When creating a direct order, choose the customer's purchase order, signed order, or another received source file under **Original customer order**. After creation it remains available under **Original customer documents**, where users may download it, replace an incorrect file, or add more supporting documents. The source file remains the source of truth; the entered reference and our line transcription do not replace it. Each file may be up to 25 MB.

### Promised Date

The delivery date committed to the customer. Edit it using **Update promised date**. If the deadline is at risk, the system generates an alert.

### Margin

The order record shows the planned margin (from the quotation). Once landed costs are accounted for, the actual margin and variance will also be displayed.

### Sending an Email from the Order Page

Click **✉ Email** in the header → a compose form opens. The `[ref:SO-XXX]` marker is automatically appended to the subject, so any client reply is linked to this order in the Inbox. Requires a personal SMTP connection configured in Settings → Integrations.

### Generating a document from a Sales Order

Click **Generate** in the order record → select language (RU / EN / HE) → the system creates a Sales Order Confirmation document.

The document is generated from a template editable at `/app/document-templates`.

**Template variables for Sales Orders:**

| Variable | Value |
|---|---|
| `{{orderNo}}` | Order number |
| `{{paymentTerms}}` | Payment terms |
| `{{incoterm}}` | Incoterm (delivery terms) |
| `{{customer.name}}` | Customer name |
| `{{lines}}` | Array of order line items |

---

## 12. Procurement

Path: `/app/procurement`

The buyer's workspace. Displays:

- **Unsourced demand** — order lines with no assigned supplier
- **Offers awaiting selection** — supplier offers pending a decision
- **Active POs** — current purchase orders

### Procurement Process

1. Confirm a Sales Order whose lines use catalog products. Confirmation creates its authoritative demand group. In `/app/procurement`, open the unsourced line's linked comparison, select eligible suppliers in **Supplier sourcing**, and create inquiry drafts. The same group remains linked through award, PO, receipt, and margin; retry cannot create another group or exceed outstanding demand. RFQ-first sourcing remains available from a catalog-matched RFQ and creates its group only once.
2. Open the supplier inquiry. A read-only user can inspect its lines and delivery evidence. To send, select an explicitly authorized personal or organization email identity, the authorized supplier recipient, and RU, EN, or HE. Review the server-generated subject, body, source reference, and line facts, add an optional note, and click **Send inquiry**. The `[ref:INQ-…]` reference links the supplier's reply back to this inquiry.
3. Do not click send repeatedly after a network error. Toplegen reuses the same saved submission key. If failure is confirmed before submission, click **Prepare retry**; this fills the form, while the linked immutable revision is saved only by the later **Send**. If the outcome is uncertain, verify it externally and record evidence. **Confirmed delivered** finalizes the delivery without a resend. **Confirmed not delivered** allows **Prepare retry** only when no reviewed supplier response contradicts it; the later **Send** requires explicit duplicate-risk confirmation.
4. For an incoming supplier email linked to the supplier company, open the thread in `/app/inbox` and click **Review supplier response**. Select the active inquiry and parse the email. Toplegen preserves the original message as immutable evidence.
5. Correct every inquiry line: mapping, quoted quantity/unit, price/currency, MOQ, multiple, lead time, validity, substitute or no-bid, plus the commercial terms. Save the correction, then click **Approve for comparison**. Missing or ambiguous data blocks approval; concurrent edits reload the latest revision.
6. If parsing fails, use the visible recovery task and the explicit retry action. The same failed submission does not create duplicates; a new retry preserves the evidence and resolves the same task after success.
7. Allocate quantities across reviewed offers. The screen enforces validity, MOQ and supplier quantity multiples.
8. Click **Save supplier award**. This saves an immutable sourcing decision and does not create a purchase order; PO conversion is a separate procurement step.

Supplier-response review supports incoming email evidence, PDF/XLSX/CSV/TXT/image attachments, and operator-recorded phone, WhatsApp, or offline responses. Uploaded files are unavailable for download or parsing until the internal malware scanner records a clean verdict; failures remain visible as recovery work.

### Direct and historical trades

Path: `/app/trade-records`

Use this route when a purchase already happened outside Toplegen or historical business documents must be entered retrospectively. Do not create fictional supplier inquiries, offers, or awards for that purpose.

1. Click **Add trade** and choose the mode. When you arrive from Purchase Orders through **Record historical trade**, the form is already open in **Historical — already completed** mode. This mode records evidence only and does not change inventory, balances, tasks, or shipments. **Current direct purchase** preserves the facts and marks the record for follow-up.
2. Enter the supplier, purchase document and date, currency, item lines, and amounts. Select an existing company or preserve the exact party name shown in the source document.
3. If the goods were already sold, add the customer, sale document/date, and sale amount.
4. In **Delivery**, record carrier, tracking number, and Incoterm as separate fields. Do not hide a known UPS tracking number in notes.
5. Upload the supplier invoice/order and the customer order or other sales evidence separately. The files remain available in the trade record.
6. Do not click **Add trade** to correct an existing record. A user with `purchase_order.write` opens the incorrect record, chooses **Void record**, and enters a specific reason such as the authoritative record number. A read-only user does not see this action. The record leaves the working list, but its facts, documents, reason, actor, and void time remain available through **Show voided records**.

To correct a free-text buyer on a **Current** trade awaiting follow-up, open **Correct details**, change **Buyer name**, enter the reason and save. The name stays separate from CRM. Open **Buyer name history** to see the previous and corrected names, author, time and reason. A linked CRM buyer is protected. For a recorded **Historical** trade, use **Correct financial facts** with purchase write and cost read permissions, then acknowledge the evidence-only change.

Creating an inventory movement, payable/receivable, operational shipment, or normalized PO from a current direct purchase requires a separate explicit action in that workflow. The trade record itself has none of those side effects.

The form blocks a second click synchronously, and a retry with the same operation key returns the already-created record. After a lost response, retry the same operation instead of creating a new record with a new key.

### Purchase Orders

Path: `/app/purchase-orders`

Contain line items, deadlines, and the supplier. Statuses: `draft` → `sent` → `confirmed` → `received`.

**Create through procurement** opens the sourcing workspace: a new normalized PO is created only after a reviewed offer is awarded and explicitly converted. **Record historical trade** is for an already completed external purchase/sale without a required SKU; it opens the evidence route and creates no inventory or balance movements.

#### Importing a receipt from Excel

Open a sent or supplier-confirmed normalized PO and choose **Import receipt**. Upload an `.xlsx` file of up to 5 MB. Recognized RU/EN/HE quantity, supplier-code, internal-SKU, serial, and batch headers are detected automatically; enter a column letter only for a non-standard workbook. Toplegen validates the XLSX structure and exact quantity range, then displays every row as **Ready**, **Unmatched**, **Duplicate**, or **Invalid**. Preview does not change the PO or inventory.

Review excluded rows, enter the storage location, and confirm in a separate step. If rows are excluded, explicitly acknowledge that only Ready rows will be applied. Confirmation rechecks every current outstanding quantity and applies the receipt in one transaction: either all Ready rows succeed or none do. Re-uploading the same file for the same PO returns its committed result even with another mapping and cannot create another movement. The preview source is immutable against normal deletion and retention purge. Direct receipt and inbound-shipment creation are mutually exclusive under one PO lock; whichever route commits first blocks the other. Movement quantities are stored as Decimal(18,6), so fractional receipts do not accumulate Float drift. Serial-number and batch columns remain in the evidence but do not affect inventory until FEAT-041.

---

## 13. Shipments

Path: `/app/shipments`

The logistics module. Shipments are created automatically when orders are confirmed, or manually.

### Statuses

`pending` → `ready` → `dispatched` → `in_transit` → `delivered`

### Actions

- **Dispatch** — register a shipment as sent
- **Delivery** — register receipt by the customer
- **Receipt** — receive goods into the warehouse
- **Hold / Release** — freeze or unfreeze a shipment
- **Priority / Bucket** — manage shipment priority and grouping

**Batch and serial tracking.** If the product on a shipment line is tracked by **Batch** or **Serial number**, the damage report requires choosing the batch or serial received on that line, and the damaged quantity cannot exceed what is still good there. A serial number is one unit, so a damage report on a serial is always 1.

### Generating a document from a Shipment

Click **Generate** in the shipment record → select language (RU / EN / HE) → the system creates a Shipment Notice document.

The document is generated from a template editable at `/app/document-templates`.

**Template variables for Shipments:**

| Variable | Value |
|---|---|
| `{{shipmentNo}}` | Shipment number |
| `{{mode}}` | Transport mode (air, sea, road, etc.) |
| `{{carrierName}}` | Carrier name |
| `{{fromLocation}}` | Origin location |
| `{{toLocation}}` | Destination location |
| `{{etd}}` | Estimated time of departure |
| `{{eta}}` | Estimated time of arrival |
| `{{loads}}` | Array of cargo line items |

### Risks

Shipments with approaching deadlines or document issues are flagged with alerts.

---

## 14. Inventory

Path: `/app/inventory-movements`

A full log of stock movements (receipts, issues, transfers). Used for tracking actual inventory levels.

Quantity must be positive, no greater than `999999999999.999999`, and use at most 6 decimal places. The system rejects invalid input before writing; it neither rounds silently nor publishes a movement when database persistence fails.

**Batch and serial tracking.** A manual write-off, adjustment, or stock count of such a product requires choosing the **Batch** or **Serial number** — the movement changes the stock of exactly that batch, and you cannot write off or adjust down more than it holds. A serial number is one unit: the quantity for write-off and adjustment is always 1, and a stock count reads 0 or 1; a serial already on hand cannot be received again.

---

## 15. Balances — AR/AP

Path: `/app/balances`

Accounts Receivable (AR) and Accounts Payable (AP).

### Balance Operations

- **Settle** — mark as paid
- **Reschedule** — move the payment due date
- **Follow-up** — log a contact regarding the outstanding balance
- **Confirm match** — confirm that a payment matches the balance

### Overdue Balances

Balances past their due date are visually highlighted and trigger alerts. Each open alert is linked to the relevant controlled task shown in **My Work**.

---

## 16. Trial Shipments — Trials

Path: `/app/trials`

Tracks trial samples sent to customers for testing.

### Lifecycle

`open` → test report (`submit_report`) → outcome (`resolve_outcome`) → convert to sale or return

- **Convert to sale** — creates a Sales Order based on a successful trial result
- **Return from trial** — registers the return of samples

---

## 17. Claims

Path: `/app/claims`

Handles customer claims (defects, short shipments, errors).

### Statuses

`open` → `under_review` → `resolved` → `closed`

### Actions

- **Review** — take the claim into work
- **Resolve** — record the resolution (compensation, replacement, rejection)
- **Close** — close the claim

---

## 18. Reports

Path: `/app/reports`

| Report | What it shows |
|---|---|
| Sales | Sales by period, manager, and customer |
| AR | Accounts receivable |
| AP | Accounts payable |
| Shipment Delays | Overdue shipments |
| Open Obligations | Open obligations |
| RFQ Conversion | Conversion funnel: RFQ → Quotation → Order |
| Margin | Planned vs. actual margin by order |

Each report supports date range filters. Click **Export Excel** to download as an .xlsx file.

The **Sales** and **AP** report headers show when the snapshot was generated, its freshness, and the effective period. Generation time never substitutes for a source watermark: while these reports have no confirmed freshness timestamp, the field says **Unavailable**. KPI cards and report rows follow below. An empty result means no rows match the selected filters; a server failure is shown separately with **Retry** and is never disguised as a zero result. The other detailed reports still use their own presentation and do not promise this shared metadata set yet.

Availability and freshness are separate on the management picture. **Ordered, not shipped** remains available when its live orders were read; a missing margin calculation marks only that row's margin metadata as partial. A stale snapshot is labelled independently. **Open work** shows the full next action and uses a dash when no due date exists.

---

## 19. Supplier Price Lists

Path: `/app/price-lists/upload`

Import supplier price lists in Excel format (.xlsx).

### Import Process

1. Select an Excel file
2. Map the columns (which column corresponds to SKU, price, description, etc.)
3. The column mapping is saved per supplier — it will be pre-filled on the next import
4. Click **Import** — the system compares the data against the catalog and highlights discrepancies

### Import Statuses

Each price list import has a status:

| Status | Description |
|---|---|
| **Active** (green) | The most recent import for this supplier |
| **Stale** (amber) | Superseded by a newer import for the same supplier — set automatically |
| **Archived** (grey) | Manually archived by a user |

Only one import per supplier is **Active** at any time. When a new price list is imported, the previous Active import automatically becomes **Stale**.

The **Archive** button is available for Active and Stale imports.

### Unmatched Items

Path: `/app/price-lists/unmatched/[importId]`

Line items that could not be automatically matched to catalog products are placed in the **Unmatched items** section.

For each unmatched item, two modes are available:

**Mode "Match to existing"**
- Enter the ID of an existing catalog product
- Click **Match** — the item is linked to that product

**Mode "Create new product"**
- **Name** field — pre-filled from the price list (can be edited)
- **SKU** field — pre-filled from the supplier code (can be edited)
- Click **Create & Match** — the system creates a new product in the catalog and immediately links the price list item to it

---

## 20. Documents

Path: `/app/document-templates`

### Templates

The system supports templates for:
- **Quotation** — RU / EN / HE
- **Specification** — RU / EN / HE
- **Invoice** — RU / EN / HE
- **Sales Order Confirmation** — RU / EN / HE
- **Shipment Notice** — RU / EN / HE

Templates are written in Handlebars HTML. They can be edited using the built-in editor — changes take effect immediately. Click **Reset** to restore the default template.

### Template Variables — General

| Variable | Value |
|---|---|
| `{{ourCompany.name}}` | Your company name |
| `{{ourCompany.address}}` | Address |
| `{{ourCompany.phone}}` | Phone |
| `{{ourCompany.email}}` | Email |
| `{{ourCompany.taxId}}` | Tax ID |
| `{{ourCompany.bankDetails}}` | Bank details |
| `{{customer.name}}` | Customer name |
| `{{quotationNo}}` | Quotation number |
| `{{lines}}` | Array of line items |
| `{{totalAmount}}` | Total amount |

### Template Variables — Sales Orders

| Variable | Value |
|---|---|
| `{{orderNo}}` | Order number |
| `{{paymentTerms}}` | Payment terms |
| `{{incoterm}}` | Incoterm (delivery terms) |
| `{{customer.name}}` | Customer name |
| `{{lines}}` | Array of order line items |

### Template Variables — Shipments

| Variable | Value |
|---|---|
| `{{shipmentNo}}` | Shipment number |
| `{{mode}}` | Transport mode |
| `{{carrierName}}` | Carrier name |
| `{{fromLocation}}` | Origin location |
| `{{toLocation}}` | Destination location |
| `{{etd}}` | Estimated time of departure |
| `{{eta}}` | Estimated time of arrival |
| `{{loads}}` | Array of cargo line items |

---

## 21. System Settings

### Company (`/app/settings/company`)

Company name, logo, address, phone, email, Tax ID, and bank details. All of this information is used when generating documents.

### Users (`/app/settings/users`)

- Create users (username, password, name, email, roles)
- Modify roles
- Activate / deactivate accounts

### Roles (`/app/settings/roles`)

System roles (system_admin, director, manager, etc.) — permissions are view-only. Custom roles — permissions can be edited using checkboxes.

### Notifications (`/app/settings/notifications`)

Rules for automated notifications:
- **Trigger** — the event that causes a notification (overdue RFQ, low margin, overdue payment, etc.)
- **Delay** — how many hours after the event to send the notification
- **Channels** — in-app / email / Telegram
- **Recipient** — the responsible user, a role, or a specific user

### Approval Rules (`/app/settings/approval-rules`)

- **Minimum Margin (%)** — quotations with a margin below this threshold are sent for approval
- **Price Change Threshold (%)** — price changes after order confirmation that exceed this threshold require approval

### Pricing (`/app/settings/pricing`)

Automatic markup rules:
- **Type** — markup_pct (%), fixed_margin (%), fixed_price
- **Scope** — global / category / manufacturer / client
- **Priority** — more specific rules take higher priority

### Email connections (`/app/settings/email`)

Google and Microsoft 365 authorization are the primary choices. Employees connect a private work mailbox under **My Profile → My email**. Administrators connect company mailboxes during **Setup → Integrations** or later in **Settings → Email**, then grant Incoming mail, Outgoing mail, and Manage independently to people or roles. Provider results return to the exact initiating page. Setup may be skipped, but email stays visibly **Not ready** and email actions remain blocked.

The first working connection establishes a permanent cutoff. New mail received after it is processed automatically. Earlier mail is not sent to AI until a mailbox manager explicitly chooses **Process earlier mail** and confirms the budget warning. History runs once in the background with a separate saved cursor; reconnecting or restarting does not begin again. The mailbox card shows queued, running, completed, or safely retryable failed state.

If Google or Microsoft has not been registered by the installation operator, its card remains visible but cannot be connected. Use the collapsed **Other mail server** section only when OAuth is unavailable. SMTP/IMAP requires an app password, TLS 1.2+, supported secure ports, and a valid certificate; private corporate servers must be allowed by the installation operator. Passwords are encrypted and never returned. Disconnect blocks read and send immediately while preserving messages, delivery evidence, links, and audit history. Google revocation uses a bounded automatic job; a Google failure or Microsoft disconnect shows the explicit provider-side revoke and acknowledgement action.

Inbox, compose, quotation, supplier inquiry, notification, and shipment email actions require you to choose an authorized sender explicitly. No flow silently falls back to another mailbox. Authorization is checked again immediately before sending.

Automatic shipment status changes do not send customer email because there is no initiating employee to choose the sender. Open the shipment and use **Notify customer**, choose the mailbox, and submit once. The browser keeps the same operation identity across a lost response. If the result is unknown, the page shows the stable Message-ID and blocks a blind resend for that shipment, channel, and recipient even if another mailbox is selected; give that evidence to an administrator for reconciliation. Automatic non-email channels are unaffected. Email notification rules run only with their saved employee and organization mailbox while that employee, current permissions, and mailbox grant remain active.

### Service accounts (`/app/settings/service-accounts`)

For an external agent that works on its own, without an employee. An administrator creates the account, issues a token and copies it once. The account has no password and cannot sign in. It reads companies, products, RFQs, quotations and orders, and purchase orders and shipments without prices or suppliers, and creates tasks and drafts. Documents are closed to it; it cannot confirm an order, ship, pay, approve or send. **Disable** stops all its tokens at once.

### AI & API (`/app/settings/api-tokens`)

First select OpenClaw, Claude, ChatGPT, or **Other client**. Toplegen shows the exact menu path for that client, its plan or role limitations, and `https://api.toplegen.com/mcp`. Setup is complete when the client appears under **Connected AI clients** after sign-in and approval. An ordinary employee does not run commands, build a local package, or copy a token. The connection acts as the signed-in user and is always limited by current roles and permissions.

For the fastest path, select **Copy instructions for AI** and send the text in the chat with the AI being connected. It identifies its own client and version, opens available integration settings itself, or guides the employee through the exact steps. The employee personally completes only sign-in and approval in the Toplegen window and never sends the AI a password, one-time code, cookie, or token.

The approval window shows where access will be sent: the receiver's host and port. Local apps may use `127.0.0.1`, `localhost`, or `[::1]`, marked “an app on this computer”. The client name is chosen by the app itself, so it carries an **Unverified** badge. Select **Allow** only if you started this connection yourself just now and recognise the address; otherwise select **Deny**. An invalid or missing receiver description prevents approval; return to the client and start the connection again. The approval window cannot be embedded in another site.

An unauthenticated endpoint normally responds with `401` and an OAuth discovery challenge. The client must follow it and open Toplegen. If it stops at `401` and asks for a pasted Bearer token, that client mode does not support remote-MCP OAuth; do not work around it by creating a personal access token.

Personal access tokens are under the collapsed **Developer access** section and are only for custom REST integrations.

Each internal user can create a personal access token for scripts, AI agents, and external integrations. The token runs as that user: current roles, permissions, and tenant isolation apply. If the user is deactivated or the token is revoked, requests immediately return `401`.

A completed employee password reset, login change, confirmed email change, or deactivation permanently revokes that person's personal API tokens, MCP connections, and unused connection codes. Reactivation does not restore them. After the change finishes, sign in again; if the account is disabled, first wait for reactivation. Then reconnect the required AI through Toplegen's consent screen and create a new developer token if needed.

MCP consent and personal token creation/rotation require the person's browser session. A PAT or MCP token cannot approve another connection. Service accounts and their administrator-issued tokens remain a separate authentication path. Administrators cannot yet list or individually revoke other people's personal tokens.

When a token is created, the raw value is shown once. After that, the system only shows the name, prefix, expiry, last used time, and status. Tokens can be revoked or rotated; a rotated token also shows the new raw value once.

Use the token in external requests with:

```bash
Authorization: Bearer tpl_pat_...
```

The stable public REST surface starts with `/api/v1`. Read endpoints are available for:

- `GET /api/v1/companies` and `GET /api/v1/companies/{id}`;
- `GET /api/v1/products` and `GET /api/v1/products/{id}`;
- `GET /api/v1/rfqs` and `GET /api/v1/rfqs/{id}`.

These endpoints return only data the current user can access through their roles and permissions.

The OpenAPI contract is available at `/api/v1/openapi.json`. Remote MCP uses OAuth 2.1 authorization code with PKCE S256; direct developer REST requests use PAT.

API errors include a `requestId` and machine-readable `code`. AI-facing flows should use structured errors such as `COMPANY_NOT_FOUND`, `AMBIGUOUS_MATCH`, `MISSING_PERMISSION`, `VALIDATION_ERROR`, and `CONFLICT`.

For lookup before mutation, use resolver endpoints: `/api/v1/entities/resolve/company`, `/api/v1/entities/resolve/contact`, and `/api/v1/entities/resolve/product`. The response always reports `exact`, `ambiguous`, or `not_found`; ambiguous results include `candidates`.

For AI-created RFQs, use the confirm-first contract: `POST /api/v1/actions/rfqs/prepare` returns a plan without side effects, including resolved company or candidates; `POST /api/v1/actions/rfqs/confirm` creates the RFQ only with `confirmed=true`. Send `Idempotency-Key` on confirm retries so the retry does not create a second RFQ. The confirm result is stored for 24 hours; reusing the same key with a different body/path returns a structured conflict.

If a script already knows `requesterCompanyId`, it can create an RFQ directly through `POST /api/v1/rfqs`. Use `PATCH /api/v1/rfqs/{id}` and `PATCH /api/v1/rfqs/{id}/status` for updates. Send `Idempotency-Key` on every mutating request. If the company is only supplied as text, call a resolver first or use AI prepare/confirm; direct create without `requesterCompanyId` returns `COMPANY_ID_REQUIRED`.

After OAuth connection, remote MCP exposes `list_companies`, `resolve_company`, `prepare_rfq`, `confirm_rfq`, `create_rfq`, `update_rfq_status`, and the other operational tools allowed to that user.

### Integrations Hub (`/app/settings/integrations`)

A single page showing the connection status of all integrations:

| Integration | Connection status |
|---|---|
| **Email** | Shows the ownership-aware Google, Microsoft 365, and protected SMTP/IMAP connections and links to `/app/settings/email`. Organization grants and read/send health are managed there. |
| **Telegram** | Green dot — bot is configured; grey — not configured. Link to `/app/settings/messenger` |
| **QuickBooks** | Green — all 6 account codes mapped; amber — partial mapping; grey — not configured. Link to `/app/settings/qb-export` |

Use this page for a quick health check of all integrations.

### Messaging (`/app/settings/messenger`)

Connecting Telegram takes 4 steps:

1. **Create a bot** — open Telegram, find @BotFather, send `/newbot` and follow the prompts. Copy the token (format: `1234567890:AAF...`).
2. **Connect the token** — paste the token into the Bot Token field and click Connect. The system registers the webhook automatically.
3. **Link users** — enter each system user's Telegram chat ID. You can find your chat ID by messaging @userinfobot or by sending `/start` to your bot — the ID appears in the response. Add a link: system user → Telegram chat ID.
4. **Done** — the bot is active.

**Using the bot after setup:**
- Send `/start` to the bot — you'll get a confirmation and a list of commands.
- `/status [order number]` — query the status of an order or RFQ. Example: `/status ORD-2024-001`.
- Incoming text messages from linked users automatically appear in the system **Inbox**.

**Security:** the bot only responds to linked users. An unlinked Telegram account receives an access-restriction message — no system data is exposed.

**Where to get your Telegram chat ID:** message @userinfobot in Telegram — it replies with your user ID. For private chats, your user ID equals your chat ID.

### QuickBooks Account Mapping (`/app/settings/qb-export`)

The **Chart of Accounts / Account Mapping** section appears above the CSV download area. Enter the numeric account codes from your QuickBooks Chart of Accounts.

| Field | Example code | Purpose |
|---|---|---|
| **Sales Revenue** | 4000 | Income from sales |
| **Accounts Receivable** | 1200 | Money owed by customers |
| **Cost of Goods Sold** | 5000 | Purchase cost of sold products |
| **Freight & Landed Costs** | 5010 | Shipping, customs, and import costs |
| **Accounts Payable** | 2000 | Money owed to suppliers |
| **Customer Deposits** | 2100 | Prepayments from customers |

After saving → CSV exports automatically use these codes.

If mapping is not configured → CSV uses generic labels. The file still works, but will require manual mapping in QuickBooks.

**Fault isolation:** incorrect account codes only affect CSV export. All other system functions continue to work normally.

### Currency Rates (`/app/settings/currencies`)

- Auto-fetch from the Bank of Israel and open.er-api.com
- Manual rate entry for any currency
- Rate history is retained

### Data Import (`/app/settings/migration`)

- Excel import: companies, products, balances
- **iCount Sync** — sync data from iCount (customers, suppliers, products, documents)

Import order: first **Companies**, then **Products**, then **Balances**.

---

## 22. AI Agent

The AI Agent is a built-in assistant that automates routine operations — creating RFQs from emails, drafting quotations, summarizing shipment status, logging claims. It is accessed via the **sparkle icon (✦)** in the top navigation bar, available to all users with the `ai.use` permission.

### How it works

1. Click the **✦ (AI Agent)** button in the app bar.
2. A floating panel opens. Select one of the available **skills** (tasks the agent can perform).
3. Depending on the skill, fill in the required input (email text, RFQ number, company name, etc.).
4. Click **Send**. The agent processes the request and replies in the chat.
5. If the agent produces a draft action (e.g., a pre-filled form), a **draft card** appears below the reply — click **Open Form →** to open the pre-filled page and confirm.

### Available skills

| Skill | What it does | Input required |
|---|---|---|
| **Email → RFQ** | Extracts an RFQ from an email thread (products, quantities, company) | Paste the email text |
| **Daily Digest** | Summarizes open tasks, unanswered RFQs, and pending approvals | No input needed |
| **Receivables Digest** | Prioritizes overdue customer balances and source-backed next collection actions | No input needed |
| **Quotation Draft** | Builds a quotation draft for a specific RFQ with prices applied | RFQ number |
| **Claim Intake** | Classifies a complaint and fills in the claim form | Paste the complaint text |
| **Shipment Summary** | Shows current status, route, and ETA for a shipment | Shipment ID or company name |

> **Note:** Only the skills you have permission to use are shown. Receivables Digest requires `balances.read`; it is read-only and never invents payments, settlement terms, credits, discounts, or write-offs.

### Draft cards

When the agent prepares an action for you to confirm, it shows a **draft card**:

- **Violet card** — The agent has pre-filled a form. Click **Open Form →** to open the page and review before saving. Nothing is saved until you submit the form yourself.
- **Amber card** — The action requires **manager approval** before it can proceed. Shown for high-risk operations (external communications, large amounts).

The agent **never saves data automatically**. It only prepares drafts that you confirm manually.

### Audit trail

Every agent invocation is recorded in the system audit log with: who called it, which skill, what tools were used, and the output summary. Agents can be audited at Settings → Audit Log.

### Resetting the conversation

Click **Reset** in the panel header to clear the chat and start a new session. The agent has no memory between sessions.

---

## 23. Client Portal

URL: `https://portal.toplegen.com`

The Client Portal is an optional, separate interface for external customers. Clients use their own credentials, isolated from internal staff. Every session is limited to the active portal membership and its configured customer company. Email remains a valid service channel and must lead to the same internal business outcome.

### Inviting a Client

1. Open the company record in CRM (`/app/companies/[id]`).
2. Click **Invite to Portal**.
3. Fill in: client name, email, and whether they can place RFQ orders.
4. Click **Send invite** — the client receives an email with a one-time link.
5. The client clicks the link, sets a password, and gains access.

### What clients can do

| Section | Description |
|---|---|
| **Home** | Customer-scoped summary of current work and receivables |
| **RFQs** | Create a new RFQ when `canPlaceOrders` is enabled; a retry does not create duplicate work |
| **Quotations** | Read sent quotations and accept, decline, or discuss the exact displayed revision |
| **Orders** | Read customer orders, statuses, commitments, and linked shipments |
| **Shipments** | Read source-backed shipment contents, events, tracking, and freshness |
| **Documents** | Read safe metadata for generated and issued customer documents |
| **Balance** | Read authoritative open and settled receivables by currency and source freshness |
| **Settings** | Change language (EN / RU / HE), password, and portal API tokens |

The portal does not let a customer confirm delivery, edit internal operational records, or perform supplier self-service. Disabled actions fail explicitly. If current data is unavailable, the UI says **unavailable** rather than showing a false zero. On mobile the navigation is a scrollable bottom rail; Hebrew uses RTL.

### Portal API Tokens And External AI

In `/portal/settings`, a customer can create a portal API token for Codex, Claude, a script, or another AI client. The token starts with `tpl_portal_pat_`, is shown once, and works only inside the active portal membership: that user's orders, RFQs, shipments, documents, balance, and quotations.

For MCP, use the same `@toplegen/mcp` server with `TOPLEGEN_AUTH_MODE=portal`, `TOPLEGEN_BASE_URL=https://portal.toplegen.com`, and `TOPLEGEN_PORTAL_TOKEN=tpl_portal_pat_...`. Portal mode exposes customer-scoped reads plus `portal_create_rfq`, `portal_list_quotations`, `portal_get_quotation`, `portal_accept_quotation`, `portal_decline_quotation`, and `portal_discuss_quotation`.

Portal RFQ creation goes through `POST /portal/api/v1/rfqs` or tool `portal_create_rfq`. Quotation decisions use `POST /portal/api/v1/quotations/{id}/accept`, `/decline`, or `/discuss`. Every mutation requires an `Idempotency-Key`: reuse it only for a retry of the same intentional action. The AI agent does not choose the company; it comes from the portal membership. If RFQ placement is disabled for that customer, the request returns `403` and the customer should contact the supplier.

### Communication fallback

The portal is not a prerequisite. A customer may submit or discuss the same business request by email or another configured channel. Staff must continue the same authoritative RFQ, quotation, order, shipment, and finance workflow rather than creating a portal-only state.

### Single-organization installation

The supported self-hosted profile represents one supplier organization per installation. Cross-supplier switching and a shared SaaS marketplace are not part of the reference release.

### Revoking access

Portal access is managed via membership status in the database. To revoke, set the membership `status` to `inactive` (currently via admin tools — UI revoke coming in v1.5).

---

## Demo Data

The dashboard (`/app`) has **Load demo data** and **Remove demo data** buttons.

### What is demo data

Demo data is a pre-loaded set of sample companies, products, RFQs, orders, and other records for exploring system features. It is not real working data.

### Important: edits to demo data are not preserved

> If you edit demo companies, demo orders, or any other demo records, those changes **will be deleted along with the demo data** when you click "Remove demo data". Demo records are identified by fixed internal IDs and are removed entirely, regardless of any edits made to them.
>
> **Do not use demo records as a starting point for real work** — create your own companies, products, and orders from scratch.

### When to remove demo data

The system automatically detects whether you have real data (your own companies, RFQs, orders). Once real data is present, the "Remove demo data" button is highlighted in amber with the prompt "You have real data — ready to remove demo data?". After removing demo data when real data exists, the buttons disappear permanently.

---

## Frequently Asked Questions

**Q: How do I create a Quotation without an RFQ?**  
A: Go to `/app/quotations` → click **+ New quotation** → select a customer and add line items manually.

**Q: How do I view all outstanding balances for a customer?**  
A: Open the company record → go to the **Balances** tab.

**Q: How do I edit a Quotation template?**  
A: Go to `/app/document-templates` → select the type and language → edit the HTML → click **Save**.

**Q: How do I add a new user?**  
A: Go to `/app/settings/users` → fill in the form on the right → click **Create user**.

**Q: What should I do if a currency rate is outdated?**  
A: Go to `/app/settings/currencies` → click **Fetch rates** to pull the latest rates from the connected central bank (Bank of Israel, OpenExchangeRates, or your configured provider), or enter a rate manually.

**Q: How do I sync data with iCount?**  
A: Go to `/app/settings/migration` → **Sync with iCount**, select the data types, then **Run sync**. Each type shows created, updated, skipped and, when known, unread records. **Done** means the result was confirmed; documents also require both the document and customer-statement checks to complete. **Partial** means some records were not read and were left unchanged. **Failed** means the run did not finish; previously saved changes may remain. **Unconfirmed** means the final result is not confirmed. Check the recent history before running again.

An interrupted document run shows saved changes and the remaining count. Provisional counts are marked as a lower bound; an unknown remainder stays “unknown”. A malformed response displays an error and removes the previous run's result. History shows the run's start time and current status. The last successful sync time changes only after confirmed success. Only one sync runs at a time.

**Q: I don't see the AI Agent button.**  
A: The ✦ button is only visible to users with the `ai.use` permission. Ask your administrator to enable it for your role in Settings → Roles.

**Q: Can the agent accidentally save or delete something?**  
A: No. The agent only prepares draft cards. You must open the form and submit it yourself. No data is written automatically.

**Q: The agent says "AI agent not configured".**  
A: The `OPENAI_API_KEY` environment variable is not set on the server. Contact your system administrator.

**Q: How do I invite a client to the customer portal? (how to give a client access / send a portal invite / portal invite link)**  
A: Open the company card at `/app/companies/[id]` → click **Invite to Portal** → enter name, email, and whether the client can place RFQs → **Send invite**. The client will receive an email with a link, set their password, and log in to `https://portal.toplegen.com`. See section [23. Client Portal](#23-client-portal) for supported actions, boundaries, and revoking access.

**Q: The client did not receive the invitation email. What do I do?**  
A: 1) Ask the client to check their spam folder; 2) on `/app/companies/[id]` → Portal tab — check invite status (sent/accepted/expired); 3) re-send the invite using the same **Invite to Portal** button — this resends the email. If SMTP is not configured (ask your admin), no email is sent.

**Q: How do I revoke a client's portal access?**  
A: In Phase 1 — by changing the membership status in the DB (`status = inactive`). A UI button is planned for v1.5. For urgent cases, contact your administrator.

**Q: Can one client switch between several suppliers in one installation?**

A: No. The supported self-hosted profile represents one supplier organization per installation. The customer sees only the company scope configured by their active portal membership.

---

*This manual reflects the single-company reference release (updated July 15, 2026). Documentation is updated after each release.*

### Changing an employee login or email

In Settings → Users, open Login and email, choose the action and reason, review the value and explicitly confirm. A new email remains pending until the employee confirms the emailed link. The separate login does not change when email changes. Opening the link does not change the account; confirmation requires a button click. Login changes and email confirmation end old sessions and invalidate reset links.

For an unknown outcome, use Check status. Do not create another request: the first may have committed. A missing receipt requires administrator reconciliation. Provider acceptance does not prove mailbox delivery.
