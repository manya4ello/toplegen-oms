import { createHash } from 'node:crypto';

export const MCP_ACCESS_TOKEN_PREFIX = 'tpl_mcp_at_';
export const MCP_REFRESH_TOKEN_PREFIX = 'tpl_mcp_rt_';
export const MCP_CLIENT_ID_PREFIX = 'tpl_mcp_client_';
export const MCP_SCOPE = 'mcp:tools';

export function hashMcpOAuthSecret(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function mcpResourceUrl(): string {
  const apiUrl =
    process.env.MCP_RESOURCE_URL ??
    `${process.env.DEPLOYMENT_API_URL ?? 'http://localhost:4000'}/mcp`;
  return apiUrl.trim().replace(/\/+$/, '');
}

export function mcpAuthorizationServerUrl(): string {
  return new URL(mcpResourceUrl()).origin;
}

export function mcpAuthorizationEndpoint(): string {
  const appUrl = process.env.APP_URL ?? 'http://localhost:3000';
  return new URL('/oauth/authorize', appUrl).toString();
}
