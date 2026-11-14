import { renderToStaticMarkup } from "react-dom/server";
import {
  DirectTradeRecordsClient,
  canShowDirectTradeForm,
  fetchDirectTradeOwner,
} from "./direct-trade-records-client";

jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: jest.fn(), refresh: jest.fn() }),
}));

jest.mock("@/components/providers", () => ({
  useLocale: () => ({ locale: "en" }),
}));

describe("DirectTradeRecordsClient entry mode", () => {
  it("keeps historical create intent while waiting for current-user verification", async () => {
    const html = renderToStaticMarkup(
      <DirectTradeRecordsClient
        initialMode="historical_completed"
        initialOpen
      />,
    );

    expect(html).toContain(">Close form<");
    expect(html).toContain('role="status"');
    expect(html).toContain("Verifying your account before opening the form");
    expect(html).not.toContain(">Save trade<");
    expect(canShowDirectTradeForm(true, true, null)).toBe(false);

    const fetcher = jest.fn().mockResolvedValue(new Response(JSON.stringify({
      user: { id: "operator-a", tenantId: "tenant-a" },
    }), { status: 200 }));
    const verifiedOwner = await fetchDirectTradeOwner(fetcher);
    expect(canShowDirectTradeForm(true, false, verifiedOwner)).toBe(true);
    expect(canShowDirectTradeForm(false, false, verifiedOwner)).toBe(false);
  });

  it("keeps the form collapsed when no create intent is supplied", () => {
    const html = renderToStaticMarkup(<DirectTradeRecordsClient />);

    // BUG-197: one name for the action across the PO empty state, the page
    // heading and this button.
    expect(html).toContain(">+ Record historical trade<");
    expect(html).not.toContain(">Save trade<");
  });
});
