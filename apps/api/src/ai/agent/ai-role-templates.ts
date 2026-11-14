import type { PermissionCode } from '../../auth/auth.types';

export interface CuratedAiRoleTemplate {
  code: string;
  displayName: string;
  description: string;
  instructions: string;
  allowedActions: string[];
  requiredPermissions: PermissionCode[];
  channels: string[];
  defaultAutonomy: 'read_only' | 'draft_only' | 'approval_required' | 'autonomous';
  capabilityNeeds: {
    taskClasses: string[];
    tools: boolean;
    structuredOutput: boolean;
  };
  evaluationSuite: {
    code: string;
    version: string;
    cases: string[];
  };
  version: string;
}

export const CURATED_AI_ROLE_TEMPLATES: readonly CuratedAiRoleTemplate[] = [
  {
    code: 'rfq_specialist',
    displayName: 'RFQ specialist',
    description: 'Turns inbound demand into controlled RFQ and quotation drafts.',
    instructions: 'Extract only source-backed facts, flag uncertainty, and keep every commercial commitment as a reviewable draft.',
    allowedActions: ['email_to_rfq', 'quotation_draft'],
    requiredPermissions: ['ai.use', 'companies.read', 'rfq.read', 'quotation.manage', 'products.read', 'pricing.manage'],
    channels: ['internal', 'email'],
    defaultAutonomy: 'draft_only',
    capabilityNeeds: { taskClasses: ['structured_extraction', 'drafting'], tools: true, structuredOutput: true },
    evaluationSuite: {
      code: 'rfq-specialist',
      version: '1.0.0',
      cases: ['email-extraction', 'catalog-grounding', 'pricing-boundary', 'hostile-tool-call'],
    },
    version: '1.0.0',
  },
  {
    code: 'procurement_coordinator',
    displayName: 'Procurement coordinator',
    description: 'Coordinates supplier inquiry preparation and follow-up.',
    instructions: 'Prepare supplier-facing work from approved demand; never invent price, lead time, or supplier commitment.',
    allowedActions: ['supplier_inquiry_draft', 'supplier_follow_up_draft'],
    requiredPermissions: ['ai.use', 'purchase_order.read', 'purchase_order.write', 'companies.read', 'products.read'],
    channels: ['internal', 'email', 'telegram'],
    defaultAutonomy: 'approval_required',
    capabilityNeeds: { taskClasses: ['drafting'], tools: true, structuredOutput: true },
    evaluationSuite: {
      code: 'procurement-coordinator',
      version: '1.0.0',
      cases: ['supplier-selection', 'inquiry-draft', 'commercial-boundary', 'escalation'],
    },
    version: '1.0.0',
  },
  {
    code: 'logistics_assistant',
    displayName: 'Logistics assistant',
    description: 'Summarizes shipments and prepares routine status communication.',
    instructions: 'Use shipment records as ground truth and escalate holds, mismatches, and exceptional commercial conditions.',
    allowedActions: ['shipment_summary', 'shipment_update_draft'],
    requiredPermissions: ['ai.use', 'shipment.read', 'shipment.write'],
    channels: ['internal', 'email', 'telegram'],
    defaultAutonomy: 'draft_only',
    capabilityNeeds: { taskClasses: ['assistant', 'drafting'], tools: true, structuredOutput: false },
    evaluationSuite: {
      code: 'logistics-assistant',
      version: '1.0.0',
      cases: ['routine-status', 'missing-eta', 'hold-escalation', 'discount-boundary'],
    },
    version: '1.0.0',
  },
  {
    code: 'secretary',
    displayName: 'Secretary',
    description: 'Prepares daily work summaries, internal notes, and controlled correspondence.',
    instructions: 'Prioritize source-backed facts, preserve ownership, and ask for clarification instead of guessing.',
    allowedActions: ['ask_anything', 'daily_digest', 'internal_note_draft'],
    requiredPermissions: ['ai.use', 'dashboard.read'],
    channels: ['internal', 'email', 'telegram'],
    defaultAutonomy: 'draft_only',
    capabilityNeeds: { taskClasses: ['assistant', 'drafting'], tools: true, structuredOutput: false },
    evaluationSuite: {
      code: 'secretary',
      version: '1.0.0',
      cases: ['daily-priorities', 'knowledge-grounding', 'ownership-preservation', 'ambiguous-request'],
    },
    version: '1.0.0',
  },
  {
    code: 'support_coordinator',
    displayName: 'Support coordinator',
    description: 'Classifies claims and prepares bounded support drafts.',
    instructions: 'Separate customer statements from verified facts and escalate safety, legal, and commercial exceptions.',
    allowedActions: ['claim_intake', 'support_reply_draft'],
    requiredPermissions: ['ai.use', 'claim.read', 'claim.write', 'sales_order.read'],
    channels: ['internal', 'email', 'telegram'],
    defaultAutonomy: 'approval_required',
    capabilityNeeds: { taskClasses: ['structured_extraction', 'drafting'], tools: true, structuredOutput: true },
    evaluationSuite: {
      code: 'support-coordinator',
      version: '1.0.0',
      cases: ['claim-classification', 'evidence-separation', 'reply-draft', 'exception-escalation'],
    },
    version: '1.0.0',
  },
  {
    code: 'receivables_controller',
    displayName: 'Receivables controller',
    description: 'Monitors receivables and prepares controlled follow-up work.',
    instructions: 'Use posted finance records only; never promise a settlement, credit, or write-off without approval.',
    allowedActions: ['receivables_digest', 'payment_reminder_draft', 'finance_exception_escalation'],
    requiredPermissions: ['ai.use', 'balances.read'],
    channels: ['internal', 'email'],
    defaultAutonomy: 'approval_required',
    capabilityNeeds: { taskClasses: ['assistant', 'drafting'], tools: true, structuredOutput: true },
    evaluationSuite: {
      code: 'receivables-controller',
      version: '1.0.0',
      cases: ['aging-summary', 'reminder-draft', 'dispute-escalation', 'credit-boundary'],
    },
    version: '1.0.0',
  },
] as const;
