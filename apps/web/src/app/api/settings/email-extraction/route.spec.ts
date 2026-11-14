import { NextRequest } from "next/server";
import { GET, PATCH } from "./route";

const values = { expectedPolicyHash: "a".repeat(64), confidenceThreshold: 0.8, falseSkuPatterns: ["invoice"] };
function request(method = "PATCH", options: { origin?: string; site?: string; cookie?: string; type?: string; body?: string } = {}) {
  return new NextRequest(new Request("https://delta.toplegen.test/api/settings/email-extraction", {
    method, headers: { host: "delta.toplegen.test", "x-forwarded-proto": "https", origin: options.origin ?? "https://delta.toplegen.test",
      "sec-fetch-site": options.site ?? "same-origin", cookie: options.cookie ?? "toplegen_session=session-token", "content-type": options.type ?? "application/json" },
    ...(method === "PATCH" ? { body: options.body ?? JSON.stringify(values) } : {}),
  }));
}
describe("typed email extraction policy BFF", () => {
  const originalFetch = global.fetch, originalUrl = process.env.APP_URL;
  beforeEach(() => { process.env.APP_URL = "https://delta.toplegen.test"; global.fetch = jest.fn().mockResolvedValue(new Response('{"policyHash":"saved"}', { status: 200 })); });
  afterEach(() => { global.fetch = originalFetch; process.env.APP_URL = originalUrl; });
  it.each(["GET", "PATCH"])("requires session for %s", async (method) => {
    const response = await (method === "GET" ? GET : PATCH)(request(method, { cookie: "" }));
    expect(response.status).toBe(401); expect(global.fetch).not.toHaveBeenCalled();
    expect(response.headers.get("cache-control")).toContain("no-store");
  });
  it.each([{ origin: "https://evil.test" }, { site: "cross-site" }])("rejects untrusted mutation before fetch", async (options) => {
    expect((await PATCH(request("PATCH", options))).status).toBe(403); expect(global.fetch).not.toHaveBeenCalled();
  });
  it("GET uses the authenticated no-store route", async () => {
    expect((await GET(request("GET"))).status).toBe(200);
    expect(global.fetch).toHaveBeenCalledWith(expect.stringContaining("/settings/email-extraction"), expect.objectContaining({ method: "GET", cache: "no-store", redirect: "manual", headers: { Authorization: "Bearer session-token" } }));
  });
  it("PATCH forwards exact typed values without retries", async () => {
    expect((await PATCH(request())).status).toBe(200);
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(global.fetch).toHaveBeenCalledWith(expect.stringContaining("/settings/email-extraction"), expect.objectContaining({ method: "PATCH", body: JSON.stringify(values), cache: "no-store" }));
  });
  it.each(["{", JSON.stringify({ ...values, key: "arbitrary" }), JSON.stringify({ ...values, confidenceThreshold: 1.2 }), JSON.stringify({ ...values, falseSkuPatterns: [""] })])("rejects malformed policy without forwarding", async (body) => {
    expect((await PATCH(request("PATCH", { body }))).status).toBe(400); expect(global.fetch).not.toHaveBeenCalled();
  });
  it.each(["text/plain", "application/jsonp"])("requires JSON rather than %s", async (type) => { expect((await PATCH(request("PATCH", { type }))).status).toBe(415); expect(global.fetch).not.toHaveBeenCalled(); });
  it.each([403, 409, 503])("preserves upstream %s and machine code", async (status) => {
    const payload = { code: "EMAIL_EXTRACTION_POLICY_CONFLICT", message: "Reload" };
    global.fetch = jest.fn().mockResolvedValue(new Response(JSON.stringify(payload), { status }));
    const response = await PATCH(request()); expect(response.status).toBe(status); expect(await response.json()).toEqual(payload);
    expect(global.fetch).toHaveBeenCalledTimes(1); expect(response.headers.get("cache-control")).toContain("no-store");
  });
  it("redacts network exceptions and does not retry a possibly committed write", async () => {
    global.fetch = jest.fn().mockRejectedValue(new Error("SECRET")); const response = await PATCH(request());
    expect(response.status).toBe(503); expect(await response.text()).not.toContain("SECRET"); expect(global.fetch).toHaveBeenCalledTimes(1);
  });
});
