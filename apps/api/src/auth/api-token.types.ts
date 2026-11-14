export interface ApiTokenSummary {
  id: string;
  name: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string;
  revokedAt: string | null;
}

export interface CreateApiTokenRequest {
  name: string;
  expiresInDays?: number;
}

export interface CreateApiTokenResponse {
  token: string;
  item: ApiTokenSummary;
}

import type { RequestAuthContext } from '../common/request-context.service';

export type ApiTokenAuthContext = RequestAuthContext;
