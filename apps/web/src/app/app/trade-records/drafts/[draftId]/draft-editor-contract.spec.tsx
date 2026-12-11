/** @jest-environment jsdom */
import { randomUUID } from "node:crypto";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { jsonResponse } from "@/test-support/dom-shims.test";
import type { DirectTradeDraft } from "../../direct-trade-draft";
import { DirectTradeDraftEditor } from "./draft-editor";

const mockRouter = { replace: jest.fn(), refresh: jest.fn() };
jest.mock("next/navigation", () => ({ useRouter: () => mockRouter }));
jest.mock("@/components/providers", () => ({ useLocale: () => ({ locale: "en" }) }));
Object.defineProperty(crypto, "randomUUID", { configurable: true, value: randomUUID });

const draft: DirectTradeDraft = {
  id: "trade", recordNo: "DRAFT-trade", status: "draft", mode: "historical_completed", updatedAt: "2026-12-11T12:00:00.000Z",
  supplierCompanyName: "Synthetic supplier", purchaseCurrencyCode: "EUR", lines: [{ description: "Synthetic sleeve", quantity: 1, uom: "pcs" }],
  contract: { id: "contract", number: "Signed-23", contractNo: "CTR-23", kind: "purchase", companyId: "supplier", status: "closed" },
};

const originalFetch = global.fetch;
afterEach(() => { global.fetch = originalFetch; jest.clearAllMocks(); });

function show(initial = draft, canManageContract = true, canWrite = true) {
  render(<DirectTradeDraftEditor initial={initial} currencies={["EUR", "ILS"]} canWrite={canWrite} canReadCost={true} canManageContract={canManageContract} />);
}
const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;

it("lets the operator unlink a no-longer-eligible contract, save the existing draft and retry confirmation", async () => {
  const next = { ...draft, contract: undefined, updatedAt: "2026-12-11T13:00:00.000Z" };
  const fetcher = jest.fn().mockResolvedValueOnce(jsonResponse({ message: "Choose an active contract within its validity dates" }, 409))
    .mockResolvedValueOnce(jsonResponse(next)).mockResolvedValueOnce(jsonResponse({ id: draft.id }));
  global.fetch = fetcher;
  show();
  expect(screen.getByRole("link", { name: "Signed-23" }).getAttribute("href")).toBe("/app/contracts/contract");
  fireEvent.click(button("Confirm trade"));
  await screen.findByText("Choose an active contract within its validity dates");
  fireEvent.click(button("Unlink contract and shipments"));
  expect(button("Confirm trade").disabled).toBe(true);
  fireEvent.click(button("Keep contract link"));
  expect(button("Save draft").disabled).toBe(true);
  fireEvent.click(button("Unlink contract and shipments"));
  fireEvent.click(button("Save draft"));
  await screen.findByText("Changes saved.");
  expect(fetcher.mock.calls[1][0]).toBe("/api/proxy/direct-trade-drafts/trade");
  expect(fetcher.mock.calls[1][1].method).toBe("PATCH");
  expect(fetcher.mock.calls[1][1].headers["Idempotency-Key"]).toBeTruthy();
  expect(JSON.parse(fetcher.mock.calls[1][1].body)).toEqual({ expectedUpdatedAt: draft.updatedAt, contractId: null, shipmentIds: [] });
  expect(screen.queryByRole("link", { name: "Signed-23" })).toBeNull();
  fireEvent.click(button("Confirm trade"));
  await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith("/app/trade-records/trade"));
  expect(JSON.parse(fetcher.mock.calls[2][1].body)).toEqual({ expectedUpdatedAt: next.updatedAt });
});

it.each([[false, false], [false, true], [true, false], [true, true]])("omits contract mutations on unrelated edits (link visible %p, permissions %p)", async (visible, allowed) => {
  const initial = { ...draft, contract: visible ? draft.contract : undefined };
  const fetcher = jest.fn().mockResolvedValue(jsonResponse({ ...initial, purchaseCurrencyCode: "ILS" }));
  global.fetch = fetcher;
  show(initial, allowed);
  expect(Boolean(screen.queryByRole("button", { name: "Unlink contract and shipments" }))).toBe(visible && allowed);
  fireEvent.focus(screen.getByRole("combobox", { name: "Purchase currency" }));
  fireEvent.click(await screen.findByRole("option", { name: "ILS" }));
  fireEvent.click(button("Save draft"));
  await screen.findByText("Changes saved.");
  expect(JSON.parse(fetcher.mock.calls[0][1].body)).toEqual({ expectedUpdatedAt: draft.updatedAt, purchaseCurrencyCode: "ILS" });
});

it("hides unlink for a read-only operator", () => {
  show(draft, true, false);
  expect(screen.queryByRole("button", { name: "Unlink contract and shipments" })).toBeNull();
});
