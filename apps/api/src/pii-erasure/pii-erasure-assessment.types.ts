export interface ErasureAssessmentFamily {
  family: string;
  linkage: 'direct' | 'contextual' | 'unsupported';
  decision: 'requires_policy' | 'requires_targeting';
  reason: string;
  fields: string[];
  candidateCount: number;
  candidateIds: string[];
  truncated: boolean;
  coverage: string;
}

export interface ErasureAssessment {
  jobId: string;
  assessedAt: string;
  executable: false;
  completeErasure: false;
  identity: 'current_user' | 'erasure_log_verified' | 'unresolved';
  families: ErasureAssessmentFamily[];
  sourceCoverage: Array<{ source: string; status: 'protected_evidence' | 'unsupported_subject_linkage' | 'unassessed' | 'requires_explicit_selection' | 'external_store'; reason: string }>;
  supportedSelections: Array<{ kind: string; family: string; fields: readonly string[]; effects: string[]; discovery: 'explicit_id'; execution: 'requires_preview_and_confirmation' }>;
  limitations: string[];
}
