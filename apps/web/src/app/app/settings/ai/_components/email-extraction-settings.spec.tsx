import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { dict, type Locale } from "@/lib/i18n";
import { EmailExtractionSettings } from "./email-extraction-settings";

let locale: Locale = "en";
jest.mock("@/components/providers", () => ({ useLocale: () => ({ t: dict[locale], locale }) }));
const snapshot = { schemaVersion: 1, revision: 3, confidenceThreshold: 0.8, falseSkuPatterns: ["invoice"], policyHash: "a".repeat(64), patternsHash: "b".repeat(64) };
function harness() {
  const states: unknown[] = [], refs: unknown[] = [], deps: unknown[][] = [];
  let si = 0, ri = 0, ei = 0, effects: (() => void)[] = [];
  jest.spyOn(React, "useState").mockImplementation(((initial: unknown) => { const i = si++; if (!(i in states)) states[i] = initial; return [states[i], (v: unknown) => { states[i] = typeof v === "function" ? v(states[i]) : v; }]; }) as never);
  jest.spyOn(React, "useRef").mockImplementation(((initial: unknown) => { const i = ri++; return refs[i] ?? (refs[i] = { current: initial }); }) as never);
  jest.spyOn(React, "useId").mockReturnValue("policy-test");
  jest.spyOn(React, "useEffect").mockImplementation((effect, dependencies) => { const i = ei++; if (!deps[i] || dependencies?.some((v, j) => !Object.is(v, deps[i][j]))) { deps[i] = [...dependencies ?? []]; effects.push(effect as () => void); } });
  function render() { si = ri = ei = 0; effects = []; const tree = EmailExtractionSettings(); effects.forEach((effect) => effect()); return tree; }
  function nodes(tree: any): any[] { return !tree?.props ? [] : [tree, ...[tree.props.children].flat(Infinity).flatMap(nodes)]; }
  function find(type: string, label?: string) { const n = nodes(render()).find((n) => n.type === type && (!label || n.props.children === label || n.props.id === label)); if (!n) throw new Error(`Missing ${type} ${label}`); return n.props; }
  async function settle() { for (let i = 0; i < 30; i++) await Promise.resolve(); return render(); }
  return { render, find, nodes, settle, html: () => renderToStaticMarkup(render()) };
}
describe("tenant matching policy controls", () => {
  const originalFetch = global.fetch;
  afterEach(() => { global.fetch = originalFetch; jest.restoreAllMocks(); locale = "en"; });
  function setup(permissions = ["settings.read", "settings.manage"]) {
    const fetcher = jest.fn().mockImplementation((url: string) => Promise.resolve(new Response(JSON.stringify(url.endsWith("auth/me") ? { user: { permissions } } : snapshot)))); global.fetch = fetcher; return fetcher;
  }
  it("loads actual settings permissions and policy independently of provider administration", async () => {
    const fetcher = setup(["settings.read"]); const h = harness(); h.render(); await h.settle();
    expect(h.html()).toContain("Email product matching"); expect(h.find("input").value).toBe("0.8"); expect(h.find("input").disabled).toBe(true);
    expect(h.nodes(h.render()).filter((n) => n.type === "button" && n.props.type === "submit")).toHaveLength(0);
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual(["/api/proxy/auth/me", "/api/settings/email-extraction"]);
  });
  it.each(["threshold", "literal"])("validates invalid %s locally without PATCH", async (field) => {
    const fetcher = setup(); const h = harness(); h.render(); await h.settle();
    h.find(field === "threshold" ? "input" : "textarea").onChange({ target: { value: field === "threshold" ? "1.2" : "x".repeat(161) } });
    await h.find("form").onSubmit({ preventDefault() {} }); await h.settle();
    expect(h.html()).toContain('role="alert"'); expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it("retains draft on hash conflict and explicitly reloads without resubmitting", async () => {
    const fetcher = setup(); const h = harness(); h.render(); await h.settle();
    h.find("input").onChange({ target: { value: "0.9" } }); h.find("textarea").onChange({ target: { value: "draft" } });
    fetcher.mockResolvedValueOnce(new Response('{"code":"EMAIL_EXTRACTION_POLICY_CONFLICT"}', { status: 409 }));
    await h.find("form").onSubmit({ preventDefault() {} }); await h.settle();
    expect(h.find("input").value).toBe("0.9"); expect(h.find("textarea").value).toBe("draft"); expect(h.html()).toContain("Settings changed elsewhere");
    expect(JSON.parse(fetcher.mock.calls[2][1].body)).toEqual({ expectedPolicyHash: snapshot.policyHash, confidenceThreshold: 0.9, falseSkuPatterns: ["draft"] });
    h.find("button", "Reload saved policy").onClick(); await h.settle();
    expect(h.find("input").value).toBe("0.8"); expect(fetcher.mock.calls.filter(([, init]) => init?.method === "PATCH")).toHaveLength(1);
  });
  it.each([403, 503])("shows distinct forbidden/unavailable policy %s", async (status) => {
    setup(); (global.fetch as jest.Mock).mockImplementation((url) => Promise.resolve(new Response(JSON.stringify(url.endsWith("auth/me") ? { user: { permissions: ["settings.read"] } } : {}), { status: url.endsWith("auth/me") ? 200 : status })));
    const h = harness(); h.render(); await h.settle(); expect(h.html()).toContain(status === 403 ? "No access to matching settings" : "Could not load matching settings");
  });
  it("treats a 200 response that is not a valid policy as a load failure, not as an empty form", async () => {
    setup(); (global.fetch as jest.Mock).mockImplementation((url) => Promise.resolve(new Response(JSON.stringify(url.endsWith("auth/me") ? { user: { permissions: ["settings.read"] } } : { invalid: true }), { status: 200 })));
    const h = harness(); h.render(); await h.settle();
    expect(h.html()).toContain("Could not load matching settings");
    expect(h.html()).not.toContain("No access to matching settings");
    expect(h.nodes(h.render()).filter((n) => n.type === "input")).toHaveLength(0);
  });
  it("requires reload after an uncertain write without retrying or losing draft", async () => {
    const fetcher = setup(); const h = harness(); h.render(); await h.settle();
    h.find("input").onChange({ target: { value: "0.93" } });
    fetcher.mockRejectedValueOnce(new Error("acknowledgement lost"));
    await h.find("form").onSubmit({ preventDefault() {} }); await h.settle();
    expect(h.find("input").value).toBe("0.93");
    expect(h.find("button", "Save policy").disabled).toBe(true);
    await h.find("form").onSubmit({ preventDefault() {} }); await h.settle();
    expect(fetcher.mock.calls.filter(([, init]) => init?.method === "PATCH")).toHaveLength(1);
  });
  it.each(["ru", "en", "he"] as const)("has translated labels and literal-only guidance in %s", async (value) => {
    locale = value; setup(); const h = harness(); h.render(); await h.settle();
    expect(h.html()).toContain(dict[value].settings.emailExtraction.heading);
    expect(h.html()).toContain(dict[value].settings.emailExtraction.patternsHint);
    expect(h.html()).toContain('for="policy-test-threshold"');
  });
});
