
### Currency directory

With a staff account that has `dashboard.read`, tenant MCP clients can call `list_currencies` without arguments to read the full currency directory configured for this Toplegen installation. The response contains `currencies`, with the `code`, `name` and `symbol` of each entry. An empty directory returns an empty array.

### Transaction participant tools (FEAT-131)

Tenant tools add `confirm_rfq_participants`, `confirm_quotation_participants`, `get_quotation_conversion_preview`, and `confirm_quotation_conversion`. Explicit mutations require `confirmed: true`, exact native version/revision proof, six canonical company UUIDs where applicable, and a caller-supplied stable `idempotencyKey`. Read current state after an uncertain response; explicitly replay only the identical request/key. No automatic POST/PATCH retries or guessed historical roles. The conversion preview exposes accepted customer totals and roles, never cost prices. Tenant tools are not registered for portal credentials.

For a correction to one RFQ customer, read `get_rfq_participant_correction_impact`, review linked documents and portal access, then use `confirm_rfq_participant_correction` with the selected role, current version, exact tax ID, card UUID, reason and stable key. A requester change permanently closes portal access to the live RFQ. An RFQ line can omit its quantity or send `null`. The public quotation tool accepts pending quantities on explicitly priced draft lines. Enter the confirmed quantities in the staff quotation editor before issue. [External contract](../../docs/API_EXTERNAL_AI.en.md#correcting-a-customer-on-an-existing-rfq)

Portal accept/decline/discuss now require `revision: { revisionId, revisionNo, revisionSnapshotHash }` from `portal_get_quotation` and an explicit stable key. They cannot apply to a different revision that appeared after the read. Existing financial, recipient and permission rules remain server-owned.

### Verified portal PDF publication (FEAT-106 U3; independently accepted locally)

Tenant-only `document_artifact_sources`, `document_artifact_candidates`, `document_artifact_get`, `document_artifact_prepare`, `document_artifact_confirm`, and `document_artifact_unpublish` share the native publication service. Prepare does not publish. Confirm/unpublish require explicit consent and the exact current version/operation contract; preserve the complete request before sending and use GET after an unknown acknowledgement. There is no automatic mutation retry. Current source/attachment ownership and native employee permissions apply; portal tools cannot publish. PDF provenance is operator-reviewed, not provider-attested. Independent U3 review accepted the native HTTP/SDK behavior and recovery contract. Wave release remains pending.

### Reviewed email actions (FEAT-066 U8; independently accepted locally, release pending)

Tenant clients use `inbox_extraction_action_prepare`, `inbox_extraction_action_get`, and `inbox_extraction_action_confirm`. Portal clients do not receive these tools. They cover product/company creation, RFQ/quotation/sales-order creation or append, and supplier purchase-price updates through the same native service as Inbox UI.

Read the current saved review and exact target version first. Prepare requires explicit intent (`confirmed: true`) and a caller-owned operation UUID. Inspect the returned effects before separate confirmation with its own stable operation UUID, exact `preparedHash`, and `confirmed: true`. Persist each exact request before sending. The current actor's mailbox, company, action and pricing permissions apply on every request; a later lookup can withhold data after access changes.

After an unknown response, call the read-only get tool using the operation ID. `not_observed` does not prove rollback. No transport retry is automatic; any deliberate retry retains the exact UUID and request. An expired preparation requires a new review/preparation, while a committed receipt remains recoverable under current permissions. These tools do not start extraction, call an AI provider, or enable background processing.

### Customer purchase orders

Use `preview_customer_po_import` with the name and optional tax identifier from the original PO. Omit `customerCompanyId` to review an unmatched draft. Supply the reviewed descriptors and original bytes to `apply_customer_po_import`. `get_customer_po_import` reads the review and its receipt after a lost response.

To resolve the buyer on the saved order, use `resolve_customer_po_buyer` with `mode: "bind"` and an active customer ID, or `mode: "create"` to create a customer from the reviewed name and tax ID. A PO without a tax ID requires a separate document through `attach_customer_po_buyer_evidence`, the exact ID transcribed from it, and a reason. Read the order with `get_sales_order` to verify its linked company. These tenant employee operations use the same permissions and idempotency keys as the public API.

### Direct trade source email

`create_direct_trade_record` accepts optional `sourceMail`. Use `kind: "inbox"` with a Toplegen thread or message UUID, or `kind: "provider"` with `provider`, the full `mailbox` address, and the provider's `externalId`. `add_direct_trade_source_mail` attaches the first source to a saved trade and requires its exact `updatedAt` as `expectedUpdatedAt` plus an idempotency key. Inbox links depend on current mailbox access. These tools do not send mail.
