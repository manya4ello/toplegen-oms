import { ToplegenApiError } from "./client.js";

export interface ToolResult extends Record<string, unknown> {
  content: Array<{ type: "text"; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export function ok(payload: unknown): ToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
    structuredContent: { result: payload },
  };
}

export function fail(error: unknown): ToolResult {
  const payload =
    error instanceof ToplegenApiError
      ? { status: error.status, error: error.payload }
      : {
          error: {
            message: error instanceof Error ? error.message : String(error),
          },
        };
  return {
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
    isError: true,
  };
}
