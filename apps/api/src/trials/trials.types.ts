export type TrialCaseStatus =
  | 'open'
  | 'awaiting_report'
  | 'successful'
  | 'unsuccessful'
  | 'inconclusive'
  | 'converted'
  | 'returned';

export interface TrialItemRecord {
  id: string;
  lineNo: number;
  productId: string | null;
  productName: string;
  quantity: number;
  uomCode: string;
  unitPrice: string | null;
  currencyCode: string | null;
  notes: string | null;
}

export interface TrialCaseListItem {
  id: string;
  caseNo: string;
  status: TrialCaseStatus;
  clientCompanyId: string;
  clientCompanyName: string;
  clientContactName: string | null;
  responsibleUser: string;
  issuedAt: string;
  dueAt: string | null;
  itemsCount: number;
  isOverdue: boolean;
}

export interface TrialCaseDetail {
  id: string;
  caseNo: string;
  status: TrialCaseStatus;
  clientCompanyId: string;
  clientCompanyName: string;
  clientContactName: string | null;
  responsibleUser: string;
  issuedAt: string;
  dueAt: string | null;
  reportText: string | null;
  reportSubmittedAt: string | null;
  outcomeNote: string | null;
  convertedToOrderId: string | null;
  convertedToOrderNo: string | null;
  notes: string | null;
  isOverdue: boolean;
  nextAction: string;
}

export interface TrialCaseWorkspace {
  trialCase: TrialCaseDetail;
  items: TrialItemRecord[];
  timeline: Array<{ at: string; label: string; actor: string }>;
}

export interface TrialCasesWorkspace {
  summary: {
    open: number;
    awaitingReport: number;
    overdue: number;
    total: number;
  };
  items: TrialCaseListItem[];
}

export interface CreateTrialCaseRequest {
  clientCompanyId: string;
  clientCompanyName: string;
  clientContactName?: string;
  responsibleUser: string;
  dueAt?: string;
  notes?: string;
  items: Array<{
    productId?: string;
    productName: string;
    quantity: number;
    uomCode: string;
    unitPrice?: string;
    currencyCode?: string;
    notes?: string;
  }>;
}

export interface SubmitTrialReportRequest {
  reportText: string;
}

export interface ResolveTrialOutcomeRequest {
  outcome: 'successful' | 'unsuccessful' | 'inconclusive';
  outcomeNote?: string;
}
