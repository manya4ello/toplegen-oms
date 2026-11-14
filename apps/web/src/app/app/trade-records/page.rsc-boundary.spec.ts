import { readFileSync } from "node:fs";
import { join } from "node:path";
import DirectTradeRecordsPage from "./page";
import { getSessionToken } from "@/lib/session";

jest.mock("next/navigation", () => ({ redirect: jest.fn() }));

jest.mock("@/lib/session", () => ({
  getSessionToken: jest.fn(),
}));

jest.mock("./direct-trade-records-client", () => ({
  DirectTradeRecordsClient: () => null,
}));

describe("Direct Trades server/client boundary", () => {
  beforeEach(() => {
    jest.mocked(getSessionToken).mockResolvedValue("test-session-token");
  });

  it("imports only the client component as a runtime value from the client module", () => {
    // Jest executes client modules as ordinary CommonJS and cannot reproduce the
    // Flight client-reference proxy used by a production Next server. Keep this
    // structural guard so server query parsing cannot depend on client exports.
    const source = readFileSync(join(__dirname, "page.tsx"), "utf8");
    const clientImport = source.match(
      /import\s*{([^}]*)}\s*from\s*["']\.\/direct-trade-records-client["'];/,
    );

    const importedNames = clientImport?.[1];
    expect(importedNames).toBeDefined();
    if (!importedNames) {
      throw new Error("Direct Trades client import was not found");
    }
    expect(
      importedNames
        .split(",")
        .map((name) => name.trim())
        .filter(Boolean),
    ).toEqual(["DirectTradeRecordsClient"]);
  });

  it("invokes the server page and preserves supported register query values", async () => {
    const element = await DirectTradeRecordsPage({
      searchParams: Promise.resolve({
        q: ["  order-42  ", "ignored"],
        mode: "historical_completed",
        sort: "supplier_asc",
        voided: "true",
        page: "3",
        create: "direct_active",
      }),
    });
    const props = (element as unknown as { props: Record<string, unknown> }).props;

    expect(props).toMatchObject({
      initialMode: "direct_active",
      initialOpen: true,
      initialQuery: {
        q: "  order-42  ",
        mode: "historical_completed",
        sort: "supplier_asc",
        voided: true,
        page: 3,
      },
    });
  });

  it("opens the entry form in historical mode for the purchase-orders link, and stays closed without a supported create value", async () => {
    const props = async (create: string | undefined) =>
      ((await DirectTradeRecordsPage({ searchParams: Promise.resolve(create ? { create } : {}) })) as unknown as {
        props: Record<string, unknown>;
      }).props;

    expect(await props("historical_completed")).toMatchObject({ initialMode: "historical_completed", initialOpen: true });
    expect(await props(undefined)).toMatchObject({ initialMode: undefined, initialOpen: false });
    expect(await props("something_else")).toMatchObject({ initialMode: undefined, initialOpen: false });
  });
});
