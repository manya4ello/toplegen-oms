import type { PermissionCode, PrincipalType } from '../../auth/auth.types';

export type SkillId =
  | 'ask_anything'
  | 'email_to_rfq'
  | 'daily_digest'
  | 'receivables_digest'
  | 'quotation_draft'
  | 'claim_intake'
  | 'shipment_summary';

export type AgentRiskLevel = 'read' | 'draft' | 'modify' | 'external';

export type AgentLang = 'ru' | 'en' | 'he';

export interface AgentInvokeRequest {
  skillId: SkillId;
  lang: AgentLang;
  /** Optional bounded AI employee identity selected by the caller. */
  aiEmployeeId?: string;
  // Skill-specific inputs
  emailThreadText?: string;   // email_to_rfq, claim_intake
  rfqId?: string;             // quotation_draft
  shipmentId?: string;        // shipment_summary
  companyName?: string;       // shipment_summary (alternative)
  userMessage?: string;       // free-form user message for context
}

export interface AgentInvokeResponse {
  message: string;
  draftCards: DraftCard[];
  auditId: string;
  execution?: {
    aiEmployeeId: string | null;
    principalUserId: string;
    preparerUserId: string;
    approverUserId: string | null;
    autonomyMode: string;
    providerCode: string;
    model: string;
    outcome: string;
  };
  needsClarification?: boolean;
  clarificationQuestion?: string;
}

export interface DraftCard {
  riskLevel: AgentRiskLevel;
  title: string;
  description: string;
  confirmUrl?: string;        // navigate to pre-filled form
  approvalRequired: boolean;
}

export interface SkillDef {
  id: SkillId;
  label: Record<AgentLang, string>;
  description: Record<AgentLang, string>;
  requiredPermissions: PermissionCode[];
  requiredInputs: Array<{
    field: keyof AgentInvokeRequest;
    label: Record<AgentLang, string>;
    minLength?: number;
  }>;
  systemPromptTemplate: string;
}

export interface SufficiencyResult {
  sufficient: boolean;
  missingFields: string[];
  clarificationQuestion: string;
}

export interface OperationalSnapshot {
  tenantId: string;
  userId: string;
  userLogin: string;
  userPermissions: PermissionCode[];
  productHelp?: Array<{
    sourceFile: string;
    title: string;
    subtitle?: string;
    content: string;
  }>;
  // Populated by OperationalSnapshotBuilder per skill
  openRfqs?: Array<{ id: string; rfqNo: string; status: string; company: string; createdAt: string }>;
  myTasks?: Array<{
    id: string;
    title: string;
    dueDate?: string;
    priority?: string;
    status: string;
    nextAction?: string;
    exceptionReason?: string;
    sourceType: string;
    sourceId?: string;
    sourceLabel?: string;
    processKey?: string;
    isException: boolean;
    waitingReason?: string;
  }>;
  openAlerts?: Array<{ id: string; title: string; severity: string; createdAt?: string }>;
  receivables?: {
    totalsByCurrency: Array<{ currency: string; openAmount: number }>;
    overdueCount: number;
    itemsWithFollowUp: number;
    criticalFollowUps: number;
    sourceEntryCount: number;
    sourceEntryLimit: number;
    truncated: boolean;
    entries: Array<{
      id: string;
      companyName: string;
      referenceNo: string;
      currencyCode: string;
      openAmount: string;
      dueDate: string;
      status: string;
      followUpPriority?: string;
      nextFollowUpAt?: string;
      reconciliationState: string;
    }>;
  };
  rfqDetail?: { id: string; rfqNo: string; company: string; lines: Array<{ productName: string; qty: number | null; uom: string; targetPrice?: number }> };
  pricingRules?: Array<{ id: string; name: string; ruleType: string; ruleValue: string; notes?: string }>;
  shipmentDetail?: { id: string; shipmentNo: string; status: string; company: string; route: string; eta?: string; loads: Array<{ id: string; status: string }> };
  matchedCompanies?: Array<{ id: string; displayName: string; legalName: string }>;
}

export interface ToolCallCandidate {
  toolName: string;
  args: Record<string, unknown>;
  riskLevel: AgentRiskLevel;
  requiredPermission: PermissionCode;
}

export interface AgentInvocationRecord {
  id: string;
  actorUserId: string;
  actorLogin: string;
  principalType?: PrincipalType;
  preparerUserId?: string;
  approverUserId?: string | null;
  tenantId: string;
  skillId: SkillId;
  inputSummary: string;
  toolCallsAttempted: string[];
  toolCallsExecuted: string[];
  toolCallsBlocked: string[];
  outputSummary: string;
  riskLevel: AgentRiskLevel;
  durationMs: number;
  createdAt: string;
}
