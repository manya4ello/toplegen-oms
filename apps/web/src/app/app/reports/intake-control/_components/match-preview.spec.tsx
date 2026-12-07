/** @jest-environment jsdom */
import { fireEvent, render, screen } from "@testing-library/react";
import { MatchPreview } from "./match-preview";

const from = "2026-11-22";
const to = "2026-11-26";
const query = `/api/proxy/inbox/threads/work-match/preview?from=${from}&to=${to}`;
const originalFetch = global.fetch;
let fetchPreview: jest.Mock;

beforeEach(() => {
  fetchPreview = jest.fn();
  global.fetch = fetchPreview;
});

afterEach(() => {
  global.fetch = originalFetch;
});

it("combines page totals and distinguishes eligible closure from a revoked match", async () => {
  fetchPreview
    .mockResolvedValueOnce({
      ok: true,
      json: async () => ({ counts: { handled: 1, wouldClose: 1, differences: 0, new: 0 }, items: [], next: "opaque-token" }),
    })
    .mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        counts: { handled: 1, wouldClose: 0, differences: 0, new: 0 },
        items: [{
          threadId: "11111111-1111-1111-1111-111111111111",
          subject: "Fwd: RFQ-942",
          createdAt: "2026-11-22T00:00:00.000Z",
          state: "handled",
          reasons: ["all_items_match"],
          targetNumber: "RFQ-942",
          closure: { eligible: false, reason: "match_revoked" },
        }],
        next: null,
      }),
    });
  render(<MatchPreview from={from} to={to} locale="en" />);
  fireEvent.click(screen.getByRole("button", { name: "Preview this period without closing mail" }));

  const link = await screen.findByRole("link", { name: "Fwd: RFQ-942" });
  expect(link.getAttribute("href")).toBe("/app/inbox?thread=11111111-1111-1111-1111-111111111111");
  expect(screen.getByText("Matches 2 · Differences 0 · New 0")).toBeTruthy();
  expect(screen.getByText("All stated lines match")).toBeTruthy();
  expect(screen.getByText("Eligible for automatic closure 1")).toBeTruthy();
  expect(screen.getByText("Stays open · Match revoked")).toBeTruthy();
  expect(screen.getByText("Rows are shown for emails you can read.")).toBeTruthy();
  expect(fetchPreview.mock.calls).toEqual([
    [query, { cache: "no-store" }],
    [`${query}&after=opaque-token`, { cache: "no-store" }],
  ]);
});

it("withholds partial totals and can resume after the rate limit on a later page", async () => {
  fetchPreview
    .mockResolvedValueOnce({
      ok: true,
      json: async () => ({ counts: { handled: 1, wouldClose: 0, differences: 0, new: 0 }, items: [], next: "opaque-token" }),
    })
    .mockResolvedValueOnce({ ok: false, status: 429 })
    .mockResolvedValueOnce({
      ok: true,
      json: async () => ({ counts: { handled: 0, wouldClose: 0, differences: 1, new: 0 }, items: [], next: null }),
    });
  render(<MatchPreview from={from} to={to} locale="en" />);
  fireEvent.click(screen.getByRole("button", { name: "Preview this period without closing mail" }));

  expect(await screen.findByText("Request limit reached. Continue the preview in a minute.")).toBeTruthy();
  expect(screen.queryByText("Matches 1 · Differences 0 · New 0")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Continue preview" }));

  expect(await screen.findByText("Matches 1 · Differences 1 · New 0")).toBeTruthy();
  expect(fetchPreview.mock.calls.map(([url]) => url)).toEqual([
    query, `${query}&after=opaque-token`, `${query}&after=opaque-token`,
  ]);
});
