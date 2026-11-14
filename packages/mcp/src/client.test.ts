import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { ToplegenApiError, ToplegenClient } from "./client.js";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("ToplegenClient", () => {
  it("sends one bodyless credential DELETE with the existing auth and MCP source headers", async () => {
    const requests: Array<{ url: string; init?: RequestInit }> = [];
    globalThis.fetch = async (url, init) => {
      requests.push({ url: String(url), init });
      return new Response(JSON.stringify({ ok: true }));
    };
    const client = new ToplegenClient({ baseUrl: "https://api.example.com", authMode: "tenant", token: "synthetic" });
    const path = "/users/11111111-1111-4111-8111-111111111111/credentials/personal-tokens/22222222-2222-4222-8222-222222222222";

    assert.deepEqual(await client.delete(path), { ok: true });

    assert.equal(requests.length, 1);
    assert.equal(requests[0]!.url, `https://api.example.com${path}`);
    assert.equal(requests[0]!.init?.method, "DELETE");
    assert.equal(requests[0]!.init?.body, undefined);
    const headers = new Headers(requests[0]!.init?.headers);
    assert.equal(headers.get("authorization"), "Bearer synthetic");
    assert.equal(headers.get("x-toplegen-source"), "mcp");
    assert.equal(headers.get("content-type"), null);
    assert.equal(headers.get("idempotency-key"), null);
  });

  it("preserves credential DELETE refusals and never retries", async () => {
    const client = new ToplegenClient({ baseUrl: "https://api.example.com", authMode: "tenant", token: "synthetic" });
    for (const status of [403, 404, 503]) {
      let calls = 0;
      const payload = { statusCode: status, message: "Synthetic credential refusal" };
      globalThis.fetch = async () => { calls++; return new Response(JSON.stringify(payload), { status }); };

      await assert.rejects(client.delete("/users/owner/credentials/mcp-connections/credential"), (error) => {
        assert.ok(error instanceof ToplegenApiError);
        assert.equal(error.status, status);
        assert.deepEqual(error.payload, payload);
        return true;
      });
      assert.equal(calls, 1);
    }
  });

  it("does not retry a credential DELETE after losing transport or its response body", async () => {
    const client = new ToplegenClient({ baseUrl: "https://api.example.com", authMode: "tenant", token: "synthetic" });
    for (const lostBody of [false, true]) {
      let calls = 0;
      const failure = new TypeError("credential acknowledgement lost");
      globalThis.fetch = async () => {
        calls++;
        if (!lostBody) throw failure;
        return { text: async () => { throw failure; } } as unknown as Response;
      };

      await assert.rejects(client.delete("/users/owner/credentials/personal-tokens/credential"), (error) => error === failure);
      assert.equal(calls, 1);
    }
  });

  it('bounds inventory fetch and response-body waits without issuing a second POST', async () => {
    const client = new ToplegenClient({ baseUrl: 'https://api.example.com', authMode: 'tenant', token: 'synthetic' });
    for (const hangBody of [false, true]) {
      let calls = 0;
      let signal: AbortSignal | null | undefined;
      globalThis.fetch = async (_url, init) => {
        calls++; signal = init?.signal;
        if (!hangBody) return new Promise<Response>(() => {});
        return { ok: true, text: () => new Promise<string>(() => {}) } as unknown as Response;
      };
      await assert.rejects(client.post('/api/v1/inventory/actions/prepare', {}, { timeoutMs: 10 }), /REQUEST_DEADLINE_EXCEEDED/);
      assert.equal(calls, 1); assert.equal(signal?.aborted, true);
    }
  });
  it('bounds read-only inventory recovery as well as writes', async () => {
    let calls = 0;
    globalThis.fetch = async () => { calls++; return new Promise<Response>(() => {}); };
    const client = new ToplegenClient({ baseUrl: 'https://api.example.com', authMode: 'tenant', token: 'synthetic' });
    await assert.rejects(client.get('/api/v1/inventory/actions/lookup', { timeoutMs: 10 }), /REQUEST_DEADLINE_EXCEEDED/);
    assert.equal(calls, 1);
  });
  it("sends one review command with its caller UUID and recovers through GET selectors", async () => {
    const requests: Array<{ url: string; init?: RequestInit }> = [];
    globalThis.fetch = async (url, init) => { requests.push({ url: String(url), init }); return new Response(JSON.stringify({ revision: 1 })); };
    const client = new ToplegenClient({ baseUrl: "https://api.example.com", authMode: "tenant", token: "synthetic" });
    const operationId = "11111111-1111-4111-8111-111111111111";
    const command = { operationId, expectedGeneration: 1, expectedSourceHash: "a".repeat(64), expectedRevision: 0, command: "item", action: "reject", itemId: "00000000-0000-0000-0000-000000000001", expectedItemRevision: 0, reason: "false mention" };
    await client.post("/api/v1/inbox/t/messages/m/extraction/review", command);
    await client.get("/api/v1/inbox/t/messages/m/extraction/review", { query: { operationId, generation: 0, beforeRevision: 1, beforeGeneration: 2, limit: 20 } });
    assert.equal(requests.length, 2);
    assert.equal(requests[0]!.init?.body, JSON.stringify(command));
    assert.equal(new Headers(requests[0]!.init?.headers).get("idempotency-key"), null);
    const query = new URL(requests[1]!.url).searchParams;
    assert.deepEqual(Object.fromEntries(query), { operationId, generation: "0", beforeRevision: "1", beforeGeneration: "2", limit: "20" });
  });
  it("attempts a review write once when its acknowledgement is lost", async () => {
    let attempts = 0;
    globalThis.fetch = async () => { attempts++; throw new TypeError("review acknowledgement lost"); };
    const client = new ToplegenClient({ baseUrl: "https://api.example.com", authMode: "tenant", token: "synthetic" });
    await assert.rejects(client.post("/api/v1/inbox/t/messages/m/extraction/review", { operationId: "11111111-1111-4111-8111-111111111111" }), /acknowledgement lost/);
    assert.equal(attempts, 1);
  });
  it("sends one exact extraction POST or policy PATCH without an invented submission key", async () => {
    const requests: Array<{ url: string; init?: RequestInit }> = [];
    globalThis.fetch = async (url, init) => {
      requests.push({ url: String(url), init });
      return new Response(JSON.stringify({ generation: 1 }));
    };
    const client = new ToplegenClient({ baseUrl: "https://api.example.com", authMode: "tenant", token: "synthetic-token" });
    const extraction = { mode: "refresh_sources", expectedGeneration: 0, expectedSourceHash: "a".repeat(64), rerank: false };
    const policy = { expectedPolicyHash: "b".repeat(64), confidenceThreshold: 0.9, falseSkuPatterns: [" Literal "] };
    await client.post("/api/v1/inbox/t/messages/m/extraction", extraction);
    await client.patch("/api/v1/settings/email-extraction", policy);
    assert.equal(requests.length, 2);
    for (const [index, body] of [extraction, policy].entries()) {
      const headers = new Headers(requests[index]!.init?.headers);
      assert.equal(headers.get("authorization"), "Bearer synthetic-token");
      assert.equal(headers.get("idempotency-key"), null);
      assert.equal(headers.get("content-type"), "application/json");
      assert.equal(requests[index]!.init?.body, JSON.stringify(body));
    }
    assert.equal(requests[0]!.init?.method, "POST");
    assert.equal(requests[1]!.init?.method, "PATCH");
  });
  it("never retries a transport failure or a lost response body after a write", async () => {
    const client = new ToplegenClient({ baseUrl: "https://api.example.com", authMode: "tenant", token: "synthetic" });
    for (const lostBody of [false, true]) {
      let writes = 0;
      const failure = new TypeError("lost acknowledgement");
      globalThis.fetch = async () => {
        writes++;
        if (!lostBody) throw failure;
        return { text: async () => { throw failure; } } as unknown as Response;
      };
      await assert.rejects(client.post("/api/v1/inbox/t/messages/m/extraction", {}), (error) => error === failure);
      assert.equal(writes, 1);
    }
  });
  it("retains the actual HTTP status and payload with exactly one request", async () => {
    for (const status of [403, 409, 503]) {
      let calls = 0;
      const payload = { code: "SYNTHETIC_REFUSAL", message: "reload canonical state" };
      globalThis.fetch = async () => {
        calls++;
        return new Response(JSON.stringify(payload), { status });
      };
      const client = new ToplegenClient({ baseUrl: "https://api.example.com", authMode: "tenant", token: "synthetic" });
      await assert.rejects(client.patch("/api/v1/settings/email-extraction", {}), (error) => {
        assert.ok(error instanceof ToplegenApiError);
        assert.equal(error.status, status);
        assert.deepEqual(error.payload, payload);
        return true;
      });
      assert.equal(calls, 1);
    }
  });
  it("sends the MCP source header on every API request", async () => {
    let receivedHeaders: Headers | undefined;
    globalThis.fetch = async (_input, init) => {
      receivedHeaders = new Headers(init?.headers);
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };

    const client = new ToplegenClient({
      baseUrl: "https://api.example.com",
      authMode: "tenant",
      token: "test-token",
    });
    await client.get("/api/v1/rfqs");

    assert.equal(receivedHeaders?.get("X-Toplegen-Source"), "mcp");
  });

  it("creates a distinct submission key for each intentional tool invocation", () => {
    const client = new ToplegenClient({
      baseUrl: "https://api.example.com",
      authMode: "tenant",
      token: "test-token",
    });

    const first = client.makeIdempotencyKey("rfq-create");
    const second = client.makeIdempotencyKey("rfq-create");

    assert.match(first, /^rfq-create-[0-9a-f-]{36}$/);
    assert.match(second, /^rfq-create-[0-9a-f-]{36}$/);
    assert.notEqual(first, second);
  });
});


it("does not retry a controlled action confirmation after a lost response", async () => {
  const original = globalThis.fetch; let writes = 0;
  globalThis.fetch = async () => { writes++; throw new TypeError("acknowledgement lost"); };
  try {
    const client = new ToplegenClient({ baseUrl: "http://api.example.test", authMode: "tenant", token: "synthetic" });
    await assert.rejects(client.post("/api/v1/inbox/t/messages/m/extraction/actions/confirm", {
      actionId: "11111111-1111-4111-8111-111111111111", operationId: "22222222-2222-4222-8222-222222222222", preparedHash: "a".repeat(64), confirmed: true,
    }), /acknowledgement lost/);
    assert.equal(writes, 1);
  } finally { globalThis.fetch = original; }
});
