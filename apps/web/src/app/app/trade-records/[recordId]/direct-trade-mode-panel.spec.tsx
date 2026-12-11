/** @jest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { installBrowserShims, jsonResponse } from "@/test-support/dom-shims.test";
import type { DirectTradeRecordItem } from "@/lib/domain";
import { DirectTradeModePanel } from "./direct-trade-mode-panel";

const mockRefresh = jest.fn();
jest.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mockRefresh }) }));
const trade = {
  id: "source",
  recordNo: "TRD-2026-0007",
  status: "recorded",
  mode: "historical_completed",
  updatedAt: "2026-12-11T00:00:00.000Z",
} as DirectTradeRecordItem;
const current = { ...trade, mode: "direct_active" as const, status: "needs_follow_up" as const };
const plan = {
  fromMode: trade.mode,
  toMode: current.mode,
  previewHash: "a".repeat(64),
  expectedUpdatedAt: trade.updatedAt,
  inventoryMovementsToCreate: 0,
  balanceEntriesToCreate: 0,
  blockedByMovements: false,
};
beforeAll(installBrowserShims);
afterEach(() => {
  cleanup();
  jest.clearAllMocks();
});

it("requires an effects preview and reason, and retries the exact command after a lost response", async () => {
  const send = jest
    .fn()
    .mockResolvedValueOnce(jsonResponse(plan))
    .mockRejectedValueOnce(new TypeError("lost response"))
    .mockResolvedValueOnce(jsonResponse({}));
  global.fetch = send;
  render(<DirectTradeModePanel record={trade} locale="en" canChange canPostStock={false} />);
  expect(screen.queryByText("Confirm change")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Move to Current" }));
  expect(await screen.findByText("Stock movements to create")).toBeTruthy();
  expect(screen.getByText("Balance entries to create")).toBeTruthy();
  const save = screen.getByRole("button", { name: "Confirm change" }) as HTMLButtonElement;
  expect(save.disabled).toBe(true);
  fireEvent.change(screen.getByRole("textbox", { name: "Reason for change" }), {
    target: { value: "Supplier confirmed pending delivery" },
  });
  fireEvent.click(save);
  await screen.findByRole("alert");
  expect((screen.getByRole("textbox") as HTMLTextAreaElement).disabled).toBe(true);
  fireEvent.click(save);
  await waitFor(() => expect(mockRefresh).toHaveBeenCalled());
  expect(send.mock.calls.map(([url]) => url)).toEqual([
    "/api/proxy/direct-trade-records/source/mode-preview",
    "/api/proxy/direct-trade-records/source/mode",
    "/api/proxy/direct-trade-records/source/mode",
  ]);
  const first = send.mock.calls[1][1],
    retry = send.mock.calls[2][1];
  expect(JSON.parse(first.body)).toEqual({
    toMode: current.mode,
    previewHash: plan.previewHash,
    reason: "Supplier confirmed pending delivery",
  });
  expect(retry.headers["Idempotency-Key"]).toBe(first.headers["Idempotency-Key"]);
  expect(retry.body).toBe(first.body);
});

it("explains a blocked reversal and keeps the linked stock action available to a warehouse writer", async () => {
  global.fetch = jest
    .fn()
    .mockResolvedValue(
      jsonResponse({ ...plan, fromMode: current.mode, toMode: trade.mode, blockedByMovements: true }),
    );
  render(<DirectTradeModePanel record={current} locale="en" canChange canPostStock />);
  expect(screen.getByRole("link").getAttribute("href")).toBe("/app/inventory-movements?sourceTrade=TRD-2026-0007");
  fireEvent.click(screen.getByRole("button", { name: "Return to Historical" }));
  expect((await screen.findByRole("alert")).textContent).toContain("linked stock or financial movements");
  expect(screen.queryByText("Confirm change")).toBeNull();
});

it.each([
  ["ru", "Перевести в текущие"],
  ["he", "העברה לעסקאות נוכחיות"],
] as const)("localizes the transition action in %s", (locale, title) => {
  const view = render(<DirectTradeModePanel record={trade} locale={locale} canChange canPostStock={false} />);
  expect(screen.getByRole("button", { name: title })).toBeTruthy();
  view.rerender(<DirectTradeModePanel record={trade} locale={locale} canChange={false} canPostStock={false} />);
  expect(screen.queryByRole("button")).toBeNull();
});
