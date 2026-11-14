/**
 * Shared label maps for all enum values displayed in the UI.
 * Rule §1.2: No raw enum values. Always use LABEL[value] ?? value.
 */

// ── Generic ──────────────────────────────────────────────────────────────────

export const ACTIVE_LABEL: Record<string, string> = {
  true: 'Active',
  false: 'Inactive',
};

// ── RFQ ──────────────────────────────────────────────────────────────────────

export const RFQ_STATUS_LABEL: Record<string, string> = {
  new: 'New',
  under_review: 'Under Review',
  sourcing: 'Sourcing',
  in_progress: 'In Progress',
  response_received: 'Response Received',
  response_sent: 'Response Sent',
  quoted: 'Quoted',
  waiting_customer: 'Waiting for Customer',
  converted: 'Converted',
  lost: 'Lost',
  closed: 'Closed',
  cancelled: 'Cancelled',
  unresolved: 'Unresolved',
};

// ── Quotation ─────────────────────────────────────────────────────────────────

export const QUOTATION_STATUS_LABEL: Record<string, string> = {
  draft: 'Draft',
  pending_approval: 'Pending Approval',
  approved: 'Approved',
  sent: 'Sent',
  partially_revised: 'Partially Revised',
  accepted: 'Accepted',
  expired: 'Expired',
  rejected: 'Rejected',
  cancelled: 'Cancelled',
  converted: 'Converted to Order',
};

export const QUOTATION_APPROVAL_LABEL: Record<string, string> = {
  pending: 'Awaiting Approval',
  approved: 'Approved',
  rejected: 'Rejected',
  not_required: 'No Approval Required',
};

// ── Sales Order ───────────────────────────────────────────────────────────────

export const SALES_ORDER_STATUS_LABEL: Record<string, string> = {
  draft: 'Draft',
  confirmed: 'Confirmed',
  partially_sourced: 'Partially Sourced',
  fully_sourced: 'Fully Sourced',
  in_fulfillment: 'In Fulfillment',
  partially_fulfilled: 'Partially Fulfilled',
  fulfilled: 'Fulfilled',
  in_progress: 'In Progress',
  completed: 'Completed',
  partially_shipped: 'Partially Shipped',
  shipped: 'Shipped',
  delivered: 'Delivered',
  closed: 'Closed',
  cancelled: 'Cancelled',
  on_hold: 'On Hold',
};

// ── Purchase Order ────────────────────────────────────────────────────────────

export const PURCHASE_ORDER_STATUS_LABEL: Record<string, string> = {
  draft: 'Draft',
  sent: 'Sent to Supplier',
  supplier_exception: 'Supplier Exception',
  confirmed: 'Confirmed',
  confirmed_by_supplier: 'Confirmed by Supplier',
  partial_ready: 'Partially Ready',
  in_transit: 'In Transit',
  partially_received: 'Partially Received',
  received: 'Received',
  closed: 'Closed',
  cancelled: 'Cancelled',
  on_hold: 'On Hold',
};

// ── Shipment ──────────────────────────────────────────────────────────────────

export const SHIPMENT_STATUS_LABEL: Record<string, string> = {
  draft: 'Draft',
  planned: 'Planned',
  packed: 'Packed',
  pending_dispatch: 'Pending Dispatch',
  dispatched: 'Dispatched',
  in_transit: 'In Transit',
  in_customs: 'In Customs',
  at_customs: 'At Customs',
  customs_cleared: 'Customs Cleared',
  delivered_to_warehouse: 'Delivered to Warehouse',
  ready_for_delivery: 'Ready for Delivery',
  partially_delivered_to_customer: 'Partially Delivered to Customer',
  delivered_to_customer: 'Delivered to Customer',
  delivered: 'Delivered',
  closed: 'Closed',
  cancelled: 'Cancelled',
  on_hold: 'On Hold',
};

export const SHIPMENT_MODE_LABEL: Record<string, string> = {
  sea: 'Sea Freight',
  air: 'Air Freight',
  road: 'Road Freight',
  courier: 'Courier',
  rail: 'Rail',
  multimodal: 'Multimodal',
};

export const CUSTOMS_STATE_LABEL: Record<string, string> = {
  not_applicable: 'Not Applicable',
  pending: 'Pending Clearance',
  cleared: 'Cleared',
  held: 'Held by Customs',
  rejected: 'Rejected',
};

export const LOAD_STATUS_LABEL: Record<string, string> = {
  pending: 'Pending',
  allocated: 'Allocated',
  posted: 'Received',
  cancelled: 'Cancelled',
};

export const LOAD_PRIORITY_LABEL: Record<string, string> = {
  critical: 'Critical',
  high: 'High',
  normal: 'Normal',
  low: 'Low',
  deferred: 'Deferred',
};

export const LOAD_BUCKET_LABEL: Record<string, string> = {
  inbound: 'Inbound',
  outbound: 'Outbound',
  holding: 'Holding',
  returns: 'Returns',
  quarantine: 'Quarantine',
};

export const EXECUTION_STATE_LABEL: Record<string, string> = {
  pending: 'Pending',
  in_progress: 'In Progress',
  completed: 'Completed',
  blocked: 'Blocked',
  cancelled: 'Cancelled',
};

export const LOAD_OPERATOR_BUCKET_LABEL: Record<string, string> = {
  standard: 'Standard',
  customer_priority: 'Customer Priority',
  exception: 'Exception',
  deferred: 'Deferred',
};

export const LOAD_OPERATOR_PRIORITY_LABEL: Record<string, string> = {
  normal: 'Normal',
  expedite: 'Expedite',
  defer: 'Defer',
};

export const LOAD_ALLOCATION_PRIORITY_LABEL: Record<string, string> = {
  ready_now: 'Ready to Dispatch',
  watch: 'Watch',
  blocked: 'Blocked',
};

export const LOAD_ATTENTION_LEVEL_LABEL: Record<string, string> = {
  normal: 'Normal',
  attention: 'Attention',
  critical: 'Critical',
};

export const MATCHED_BY_LABEL: Record<string, string> = {
  manual: 'Manual',
  barcode_scan: 'Barcode Scan',
  auto_match: 'Auto-match',
  bulk_receipt: 'Bulk Receipt',
};

export const MOVEMENT_TYPE_LABEL: Record<string, string> = {
  opening_balance: 'Opening Balance',
  reservation: 'Reservation',
  stock_allocation: 'Stock Allocation',
  allocation_release: 'Allocation Release',
  inbound_in_transit: 'Inbound (In Transit)',
  warehouse_receipt: 'Warehouse Receipt',
  purchase_order_receipt_import: 'PO Receipt Import',
  purchase_order_receipt_import_reversal: 'PO Receipt Reversal',
  customer_dispatch: 'Customer Dispatch',
  customer_delivery: 'Customer Delivery',
  damage_quarantine: 'Damage Quarantine',
  trial_out: 'Trial Out',
  trial_return: 'Trial Return',
  return_from_customer: 'Return from Customer',
  return_to_supplier: 'Return to Supplier',
  manual_adjustment: 'Manual Adjustment',
  write_off: 'Write-off',
  stock_count: 'Stock Count',
};

// ── Procurement ───────────────────────────────────────────────────────────────

export const INQUIRY_STATUS_LABEL: Record<string, string> = {
  draft: 'Draft',
  sent: 'Sent',
  partially_answered: 'Partially Answered',
  answered: 'Answered',
  responded: 'Response Received',
  closed: 'Closed',
  expired: 'Expired',
  cancelled: 'Cancelled',
};

export const OFFER_STATUS_LABEL: Record<string, string> = {
  draft: 'Draft',
  submitted: 'Submitted',
  received: 'Received',
  under_review: 'Under Review',
  selected: 'Selected',
  rejected: 'Rejected',
  converted: 'Converted to PO',
  closed: 'Closed',
  expired: 'Expired',
};

// ── Trial Cases ───────────────────────────────────────────────────────────────

export const TRIAL_CASE_STATUS_LABEL: Record<string, string> = {
  open: 'Open',
  awaiting_report: 'Awaiting Report',
  successful: 'Successful',
  unsuccessful: 'Unsuccessful',
  inconclusive: 'Inconclusive',
  converted: 'Converted to Order',
  returned: 'Returned',
};

// ── Claims ────────────────────────────────────────────────────────────────────

export const CLAIM_STATUS_LABEL: Record<string, string> = {
  open: 'Open',
  under_review: 'Under Review',
  accepted: 'Accepted',
  rejected: 'Rejected',
  resolved: 'Resolved',
};

// ── Balance Entries ───────────────────────────────────────────────────────────

export const BALANCE_ENTRY_STATUS_LABEL: Record<string, string> = {
  current: 'Current',
  overdue: 'Overdue',
  scheduled: 'Scheduled',
};

// ── Inbox ─────────────────────────────────────────────────────────────────────

export const INBOX_THREAD_STATUS_LABEL: Record<string, string> = {
  new: 'New',
  in_review: 'In Review',
  converted: 'Converted to RFQ',
  archived: 'Archived',
  spam: 'Spam',
};

export const INBOX_SOURCE_LABEL: Record<string, string> = {
  email: 'Email',
  whatsapp: 'WhatsApp',
  telegram: 'Telegram',
  manual: 'Manual Entry',
  portal: 'Customer Portal',
};

// ── Alerts ────────────────────────────────────────────────────────────────────

export const ALERT_SEVERITY_LABEL: Record<string, string> = {
  critical: 'Critical',
  attention: 'Attention',
  info: 'Info',
};

export const ALERT_STATUS_LABEL: Record<string, string> = {
  open: 'Open',
  acknowledged: 'Acknowledged',
  resolved: 'Resolved',
};

export const ALERT_CATEGORY_LABEL: Record<string, string> = {
  rfq_no_response: 'RFQ — No Response',
  overdue_payment_in: 'Overdue Receivable',
  overdue_payment_out: 'Overdue Payable',
  shipment_delay: 'Shipment Delay',
  shipment_risk: 'Shipment at Risk',
  approval_pending: 'Awaiting Approval',
  stock_low: 'Low Stock',
  document_missing: 'Missing Document',
  customs_hold: 'Customs Hold',
  trial_overdue: 'Trial Overdue',
  claim_open: 'Open Claim',
  system: 'System',
};

// ── Balance / Reconciliation ──────────────────────────────────────────────────

export const RECONCILIATION_STATE_LABEL: Record<string, string> = {
  open: 'Open',
  under_review: 'Under Review',
  matched: 'Matched',
  partially_matched: 'Partially Matched',
  disputed: 'Disputed',
  resolved: 'Resolved',
  written_off: 'Written Off',
};

export const RESOLUTION_OUTCOME_LABEL: Record<string, string> = {
  paid: 'Paid in Full',
  written_off: 'Written Off',
  credit_note_pending: 'Credit Note Pending',
  rescheduled_agreement: 'Rescheduled by Agreement',
};

export const RESOLUTION_REASON_LABEL: Record<string, string> = {
  customer_payment_received: 'Customer Payment Received',
  supplier_payment_sent: 'Supplier Payment Sent',
  commercial_writeoff: 'Commercial Write-off',
  credit_note_issued: 'Credit Note Issued',
  bank_reconciliation: 'Bank Reconciliation',
  dispute_settled: 'Dispute Settled',
};

export const DOCUMENT_STATUS_LABEL: Record<string, string> = {
  draft: 'Draft',
  pending: 'Pending',
  approved: 'Approved',
  rejected: 'Rejected',
  cancelled: 'Cancelled',
};

export const DOCUMENT_LEGAL_STATUS_LABEL: Record<string, string> = {
  draft: 'Draft',
  issued: 'Issued',
  sent: 'Sent to Customer',
  accepted: 'Accepted',
  superseded: 'Superseded',
};

export const DOCUMENT_ACCEPTANCE_METHOD_LABEL: Record<string, string> = {
  email_reply: 'Email Reply',
  portal_click: 'Portal Acceptance',
  signed_document: 'Signed Document',
  verbal_confirmed: 'Verbal Confirmation',
};

export const ENTITY_TYPE_LABEL: Record<string, string> = {
  rfq: 'RFQ',
  quotation: 'Quotation',
  sales_order: 'Sales Order',
  purchase_order: 'Purchase Order',
  shipment: 'Shipment',
  invoice: 'Invoice',
  balance_entry: 'Balance Entry',
  trial_case: 'Trial Case',
  claim: 'Claim',
  auth_user: 'User',
  auth_role: 'Role',
};

// ── Companies ─────────────────────────────────────────────────────────────────

export const COMPANY_ROLE_LABEL: Record<string, string> = {
  customer: 'Customer',
  supplier: 'Supplier',
  dealer: 'Dealer',
  partner: 'Partner',
  carrier: 'Carrier',
  customs_broker: 'Customs Broker',
};

// ── Users ─────────────────────────────────────────────────────────────────────

export const ROLE_LABEL: Record<string, string> = {
  system_admin: 'System Administrator',
  director: 'General Manager',
  commercial_director: 'Commercial Director',
  sales_manager: 'Sales Manager',
  purchaser: 'Purchaser',
  logistician: 'Logistician',
  accountant: 'Accountant',
  technologist: 'Technologist',
};

// ── Price Lists ───────────────────────────────────────────────────────────────

export const PRICE_LIST_IMPORT_STATUS_LABEL: Record<string, string> = {
  queued: 'Queued',
  processing: 'Processing',
  done: 'Done',
  done_with_errors: 'Done with errors',
  failed: 'Failed',
  active: 'Active',
  stale: 'Stale',
  archived: 'Archived',
};

// ── Helper ────────────────────────────────────────────────────────────────────

/**
 * Resolve a label from a map with a humanized fallback.
 * e.g. humanize('in_transit') → 'In Transit'
 */
export function humanize(value: string): string {
  return value
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

export function label(map: Record<string, string>, value: string | null | undefined): string {
  if (!value) return '—';
  return map[value] ?? humanize(value);
}
