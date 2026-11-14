import { Injectable } from '@nestjs/common';
import { AsyncLocalStorage } from 'node:async_hooks';

export type AuthSource = 'session' | 'api_token' | 'mcp_oauth';

export interface SessionRequestAuthContext {
  source: 'session';
  actorUserId?: string;
  sessionId: string;
  authorizationEpoch: number;
}

export interface ApiTokenRequestAuthContext {
  source: 'api_token';
  actorUserId?: string;
  tokenId?: string;
  tokenName?: string;
  tokenPrefix?: string;
}

export interface McpOAuthRequestAuthContext {
  source: 'mcp_oauth';
  actorUserId?: string;
  grantId: string;
  clientId: string;
  tokenPrefix: string;
}

export type RequestAuthContext =
  | SessionRequestAuthContext
  | ApiTokenRequestAuthContext
  | McpOAuthRequestAuthContext;

export interface RequestContext {
  requestId: string;
  auth?: RequestAuthContext;
}

@Injectable()
export class RequestContextService {
  private readonly storage = new AsyncLocalStorage<RequestContext>();

  run<T>(context: RequestContext, fn: () => T): T {
    return this.storage.run(context, fn) as T;
  }

  get(): RequestContext | undefined {
    return this.storage.getStore();
  }

  getRequestId(): string | undefined {
    return this.get()?.requestId;
  }

  setAuth(auth: RequestAuthContext): void {
    const context = this.storage.getStore();
    if (context) {
      context.auth = auth;
    }
  }
}
