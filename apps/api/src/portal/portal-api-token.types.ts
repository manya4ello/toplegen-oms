export interface PortalApiTokenSummary {
  id: string;
  name: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string;
  revokedAt: string | null;
}

export interface CreatePortalApiTokenRequest {
  name: string;
  expiresInDays?: number;
}

export interface CreatePortalApiTokenResponse {
  token: string;
  item: PortalApiTokenSummary;
}

export interface PortalApiTokenAuthContext {
  source: 'portal_session' | 'portal_api_token';
  tokenId?: string;
  tokenName?: string;
  tokenPrefix?: string;
}
