// Contract with the API surface: every MCP tool must call a route the API actually serves.
// A renamed or removed controller route would otherwise break the AI tool silently, because
// tools.test.ts answers every request from a stub. The route table is the generated
// docs/API_RESOURCE_MAP.generated.md, which CI keeps in sync with the controllers.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { ToplegenClient } from "./client.js";
import { registerToplegenTools } from "./tools.js";

type Handler = (input: Record<string, unknown>) => Promise<unknown>;
type Call = { method: string; path: string };

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const routes = readFileSync(join(root, "docs/API_RESOURCE_MAP.generated.md"), "utf8")
  .split(/\r?\n/)
  .map((line) => /^\| (GET|POST|PATCH|PUT|DELETE) \| `([^`]+)` \|/.exec(line))
  .filter((match): match is RegExpExecArray => match !== null)
  .map(([, method, route]) => ({
    method,
    route,
    pattern: new RegExp(`^${route.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/:[A-Za-z0-9_]+/g, "[^/]+")}$`),
  }));

// A minimal value that satisfies a JSON Schema node, so each tool reaches its HTTP call.
function sample(schema: Record<string, any>): unknown {
  if (schema.const !== undefined) return schema.const;
  if (schema.enum) return schema.enum[0];
  for (const key of ["anyOf", "oneOf"] as const) {
    if (schema[key]) return sample(schema[key].find((option: any) => option.type !== "null") ?? schema[key][0]);
  }
  if (schema.allOf) return Object.assign({}, ...schema.allOf.map((part: any) => sample(part)));
  switch (schema.type) {
    case "object": {
      const value: Record<string, unknown> = {};
      for (const name of schema.required ?? []) value[name] = sample(schema.properties?.[name] ?? {});
      return value;
    }
    case "array":
      return Array.from({ length: schema.minItems ?? 1 }, () => sample(schema.items ?? { type: "string" }));
    case "integer":
    case "number":
      return Math.max(schema.minimum ?? 1, schema.exclusiveMinimum !== undefined ? schema.exclusiveMinimum + 1 : 1);
    case "boolean":
      return true;
    case "string": {
      if (schema.format === "uuid") return "6f9619ff-8b86-4d01-b42d-00c04fc964ff";
      if (schema.format === "date-time" || schema.format === "datetime") return "2026-10-26T10:00:00.000Z";
      if (schema.format === "date") return "2026-10-26";
      if (schema.contentEncoding === "base64" || schema.format === "base64") return "eA==";
      if (schema.format === "email") return "buyer@example.com";
      const candidates = ["6f9619ff-8b86-4d01-b42d-00c04fc964ff", "a".repeat(64), "2026-10-26T10:00:00.000Z",
        "2026-10-26", "EUR", "1", "x".repeat(Math.max(1, schema.minLength ?? 1))];
      if (!schema.pattern) return candidates[candidates.length - 1];
      const pattern = new RegExp(schema.pattern);
      return candidates.find((candidate) => pattern.test(candidate)) ?? candidates[candidates.length - 1];
    }
    default:
      return "x";
  }
}

function collectCalls(authMode: "tenant" | "portal") {
  const tools = new Map<string, { inputSchema?: Record<string, z.ZodType>; handler: Handler }>();
  const server = {
    registerTool(name: string, config: { inputSchema?: Record<string, z.ZodType> }, handler: Handler) {
      tools.set(name, { inputSchema: config.inputSchema, handler });
    },
  } as unknown as McpServer;
  let calls: Call[] = [];
  const record = (method: string) => async (path: string) => {
    calls.push({ method, path: new URL(path, "http://mcp.test").pathname });
    return {};
  };
  const client = {
    get: record("GET"), post: record("POST"), patch: record("PATCH"), put: record("PUT"), delete: record("DELETE"),
    makeIdempotencyKey: (prefix: string) => `${prefix}-contract-key`,
  } as unknown as ToplegenClient;
  registerToplegenTools(server, client, authMode);
  return { tools, run: async (name: string) => {
    calls = [];
    const tool = tools.get(name)!;
    const declared = tool.inputSchema as unknown;
    const shape = (declared && typeof declared === "object" && "_zod" in declared
      ? declared : z.object((declared ?? {}) as Record<string, z.ZodType>)) as z.ZodType;
    const parsed = shape.safeParse(sample(z.toJSONSchema(shape, { io: "input", unrepresentable: "any" }) as Record<string, any>));
    if (!parsed.success) return { calls, invalid: parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`) };
    try { await tool.handler(parsed.data); } catch { /* a tool may refuse after its call; the call is what matters */ }
    return { calls, invalid: [] as string[] };
  } };
}

for (const authMode of ["tenant", "portal"] as const) {
  describe(`MCP ${authMode} tools call routes the API serves`, () => {
    it("every tool reaches an existing API route with the method it uses", async () => {
      const { tools, run } = collectCalls(authMode);
      assert.ok(tools.size > 0);
      const unreached: string[] = [];
      const missing: string[] = [];
      for (const name of [...tools.keys()].sort()) {
        const { calls, invalid } = await run(name);
        if (calls.length === 0) { unreached.push(`${name}${invalid.length ? ` (sample input rejected: ${invalid.join("; ")})` : ""}`); continue; }
        for (const call of calls) {
          if (!routes.some((route) => route.method === call.method && route.pattern.test(call.path))) {
            missing.push(`${name}: ${call.method} ${call.path}`);
          }
        }
      }
      assert.deepEqual(missing, [], `MCP tools call routes absent from the API:\n${missing.join("\n")}`);
      assert.deepEqual(unreached, [], `Tools that made no HTTP call with a schema-valid sample input:\n${unreached.join("\n")}`);
    });
  });
}

it("publishes native and public customer PO routes for each controller prefix", () => {
  for (const prefix of ["", "/api/v1"])
    for (const [method,suffix] of [["POST","customer-po-import/preview"],["GET","customer-po-import/preview/:previewId"],
      ["POST","customer-po-import/apply"],["POST",":orderId/customer-evidence"],["POST",":orderId/customer-resolution"]])
      assert.ok(routes.some(r => r.method === method && r.route === prefix+"/sales-orders/"+suffix), prefix+"/"+suffix);
});
