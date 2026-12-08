import { randomUUID } from "node:crypto";
import type { ToplegenMcpConfig } from "./config.js";

export interface RequestOptions {
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
  idempotencyKey?: string;
  /** Opt-in deadline covering fetch and response body; no automatic retries. */
  timeoutMs?: number;
}

export class ToplegenApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly payload: unknown,
  ) {
    super(message);
  }
}

export class ToplegenClient {
  constructor(private readonly config: ToplegenMcpConfig) {}

  get<T>(path: string, options: RequestOptions = {}): Promise<T> {
    return this.request<T>("GET", path, options);
  }

  delete<T>(path: string, options: RequestOptions = {}): Promise<T> {
    return this.request<T>("DELETE", path, options);
  }

  post<T>(
    path: string,
    body: unknown,
    options: RequestOptions = {},
  ): Promise<T> {
    return this.request<T>("POST", path, { ...options, body });
  }

  patch<T>(
    path: string,
    body: unknown,
    options: RequestOptions = {},
  ): Promise<T> {
    return this.request<T>("PATCH", path, { ...options, body });
  }

  makeIdempotencyKey(prefix: string): string {
    return `${prefix}-${randomUUID()}`;
  }

  private async request<T>(
    method: string,
    path: string,
    options: RequestOptions,
  ): Promise<T> {
    const url = new URL(`${this.config.baseUrl}${path}`);
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value !== undefined && value !== "") {
        url.searchParams.set(key, String(value));
      }
    }

    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.config.token}`,
      Accept: "application/json",
      "X-Toplegen-Source": "mcp",
    };
    const multipart = options.body instanceof FormData ? options.body : undefined;
    if (options.body !== undefined && !multipart) {
      headers["Content-Type"] = "application/json";
    }
    if (options.idempotencyKey) {
      headers["Idempotency-Key"] = options.idempotencyKey;
    }

    const controller = options.timeoutMs === undefined ? undefined : new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const execute = async (): Promise<T> => {
    const response = await fetch(url, {
      method,
      headers,
      body:
        options.body === undefined ? undefined : multipart ?? JSON.stringify(options.body),
      ...(controller ? { signal: controller.signal } : {}),
    });

    const text = await response.text();
    const payload = text ? parseJson(text) : null;
    if (!response.ok) {
      const message =
        payload &&
        typeof payload === "object" &&
        "message" in payload &&
        typeof payload.message === "string"
          ? payload.message
          : `Toplegen API request failed with HTTP ${response.status}`;
      throw new ToplegenApiError(message, response.status, payload);
    }

    return payload as T;
    };
    if (!controller) return execute();
    try {
      return await Promise.race([execute(), new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error('REQUEST_DEADLINE_EXCEEDED: acknowledgement unknown for writes; use read-only recovery'));
        }, options.timeoutMs);
      })]);
    } finally { if (timer !== undefined) clearTimeout(timer); }
  }
}

function parseJson(value: string): unknown {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return { raw: value };
  }
}
