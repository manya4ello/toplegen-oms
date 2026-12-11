export type SyncEntityType = 'clients' | 'suppliers' | 'products' | 'documents';

export interface SyncResult {
  entityType: SyncEntityType;
  provider: string;
  recordsTotal: number;
  recordsCreated: number;
  recordsUpdated: number;
  recordsSkipped: number;
  /**
   * Records that could not be read or safely matched to a local identity and were left
   * untouched. A non-zero value makes the run `partial`, not `done` (#36).
   */
  recordsFailed?: number;
  errorNote?: string;
  durationMs: number;
  report?: DocumentSyncReport;
  /** False when the database could not confirm the final receipt write. */
  receiptPersisted?: boolean;
}

export interface DocumentSyncReport {
  version: 1;
  scope: 'imported_document_mirror';
  nativeLedgerCompared: false;
  configurationRevision?: string;
  mirrorDays?: Record<string, string>;
  fromDate: string;
  throughDate: string;
  outcome: 'matched' | 'mismatch' | 'incomplete';
  durationMs?: number;
  clientLedger?: import('../icount/icount-client-ledger').ClientLedgerReport;
  sourceCount: number;
  localCount: number | null;
  missingCount: number | null;
  unexpectedCount: number | null;
  unknownFinancialCount: number | null;
  documentMismatchCount: number | null;
  writeProgress?: {
    phase: 'applying' | 'interrupted';
    committedCreated: number;
    committedUpdated: number;
    pending: number | null;
    countsExact: boolean;
    failedDocument: { docType: string; docNo: string } | null;
    recovery: 'retry_full_source_scan';
  };
  differences: Array<{ companyId: string | null; companyName: string | null; currencyCode: string; sourceRemaining: string; localRemaining: string }>;
}

export function syncResultConfirmed(result: SyncResult): boolean {
  return !result.errorNote && !result.recordsFailed && result.receiptPersisted === true && (result.entityType !== 'documents' ||
    (result.report?.outcome === 'matched' && result.report.clientLedger?.outcome === 'matched' && result.report.clientLedger.phase === 'verified'));
}

export interface RunSyncRequest {
  entities?: SyncEntityType[];  // defaults to all
  fromDate?: string;            // ISO date, for documents only
}
