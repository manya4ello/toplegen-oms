import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { loadConfig } from "./config.js";

describe("loadConfig", () => {
  it("loads tenant mode from TOPLEGEN_API_TOKEN", () => {
    const config = loadConfig({
      TOPLEGEN_BASE_URL: "https://api.example.com/",
      TOPLEGEN_API_TOKEN: "tpl_pat_x",
    });
    assert.deepEqual(config, {
      baseUrl: "https://api.example.com",
      authMode: "tenant",
      token: "tpl_pat_x",
    });
  });

  it("loads portal mode from TOPLEGEN_PORTAL_TOKEN", () => {
    const config = loadConfig({
      TOPLEGEN_BASE_URL: "https://api.example.com",
      TOPLEGEN_AUTH_MODE: "portal",
      TOPLEGEN_PORTAL_TOKEN: "tpl_portal_pat_x",
    });
    assert.equal(config.authMode, "portal");
    assert.equal(config.token, "tpl_portal_pat_x");
  });

  it("rejects missing base URL", () => {
    assert.throws(
      () => loadConfig({ TOPLEGEN_API_TOKEN: "x" }),
      /TOPLEGEN_BASE_URL/,
    );
  });
});
