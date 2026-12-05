export type QualitySourceKind = 'claim' | 'inventory_movement' | 'support_ticket' | 'audit' | 'software_defect';
export type QualityOutcome = 'effective' | 'ineffective' | 'insufficient';
export type QualityStart = {
  action: 'start'; sourceKind: QualitySourceKind; reference: string; containment: string; customerImpact: string;
};
export type QualityPlan = { cause: string; similarCases: string; measure: string; criterion: string };
export type QualityCommand = QualityStart
  | ({ action: 'plan'; revision: number; dueDate: string } & QualityPlan)
  | { action: 'not_required'; revision: number; rationale: string; sourceReviewed?: boolean }
  | { action: 'verify'; revision: number; outcome: QualityOutcome; observation: string; nextDueDate?: string; sourceReviewed?: boolean };
export type QualityRecord = {
  revision: number; phase: 'assessment' | 'planned' | 'rework' | 'closed';
  sourceKind: QualitySourceKind; reference: string; label: string; containment: string; customerImpact: string;
  plan?: QualityPlan; rationale?: string; externalSourceReviewed?: boolean;
  review?: { outcome: QualityOutcome; observation: string; at: string; actorId: string; actorName: string };
};
