export type IncidentSeverity = 'low' | 'medium' | 'high' | 'critical';
export type IncidentStatus = 'open' | 'contained' | 'resolved' | 'closed';

export interface CreateIncidentDto {
  title: string;
  severity: IncidentSeverity;
  detectedAt: string; // ISO datetime
  isIsraeliSevereIncident?: boolean;
  affectedDataTypes?: string[];
  notes?: string;
}

export interface UpdateIncidentDto {
  status?: IncidentStatus;
  severity?: IncidentSeverity;
  containedAt?: string;
  resolvedAt?: string;
  regulatorNotificationDueAt?: string;
  affectedDataTypes?: string[];
  notes?: string;
}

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
  notesJson?: any;
  createdAt: string;
  updatedAt: string;
}
