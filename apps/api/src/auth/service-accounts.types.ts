import type { ApiTokenSummary } from './api-token.types';

export interface CreateServiceAccountRequest {
  login: string;
  displayName: string;
}

export interface ServiceAccountSummary {
  id: string;
  login: string;
  displayName: string;
  isActive: boolean;
  roles: string[];
  permissions: string[];
  createdAt: string;
  tokens: ApiTokenSummary[];
}
