export type IncidentSeverity = 'low' | 'medium' | 'high' | 'critical';
export type IncidentStatus = 'open' | 'contained' | 'resolved' | 'closed';

export interface SecurityIncidentDto {
  id: string;
  tenantId: string;
  title: string;
  severity: IncidentSeverity;
  status: IncidentStatus;
  detectedAt: string;
  containedAt?: string;
  resolvedAt?: string;
  regulatorNotificationDueAt?: string;
  gdpr72hDeadlineAt?: string;
  isIsraeliSevereIncident: boolean;
  affectedDataTypes: string[];
  affectedTenants: string[];
  notesJson?: { text: string };
  createdAt: string;
  updatedAt: string;
}
