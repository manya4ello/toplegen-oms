import type { ApiTokenSummary } from './api-token.types';

export interface UserMcpConnectionSummary {
  id: string;
  clientName: string;
  scope: string;
  refreshPolicy: string;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string;
}

export interface UserCredentialsSummary {
  userId: string;
  personalTokens: ApiTokenSummary[];
  mcpConnections: UserMcpConnectionSummary[];
}

export type UserCredentialKind = 'personal-tokens' | 'mcp-connections';
