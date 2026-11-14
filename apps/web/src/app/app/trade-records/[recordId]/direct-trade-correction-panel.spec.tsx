import { renderToStaticMarkup } from "react-dom/server";
import type { DirectTradeRecordItem } from "@/lib/domain";
import {
  DirectTradeCorrectionPanel,
  restoreDirectTradeRecord,
  runVoidSubmission,
  voidDirectTradeRecord,
} from "./direct-trade-correction-panel";

jest.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: jest.fn() }),
}));

jest.mock("@/components/providers", () => ({
  useLocale: () => ({ locale: "en" }),
}));

const record: DirectTradeRecordItem = {
  id: "33333333-3333-4333-8333-333333333333",
  recordNo: "TRD-2026-0147",
  mode: "historical_completed",
  status: "voided",
  supplierCompanyId: null,
  supplierCompanyName: "M.Rossi",
  customerCompanyId: null,
  customerCompanyName: null,
  purchaseReference: "32P",
  purchaseDate: "2026-06-09T00:00:00.000Z",
  purchaseCurrencyCode: "EUR",
  purchaseGoodsAmount: "10528.15",
  purchaseAdditionalCost: null,
  purchaseTotalAmount: "10528.15",
  saleReference: null,
  saleDate: null,
  saleCurrencyCode: null,
  saleTotalAmount: null,
  incoterm: null,
  carrierName: null,
  trackingRef: null,
  lines: [{ description: "Ship.124 M.Rossi 32P", quantity: 1, uom: "pcs" }],
  notes: null,
  sourceThreadId: null,
  sourceMessageId: null,
  sourceActivityId: null,
  createdByUserId: "11111111-1111-4111-8111-111111111111",
  createdByName: "Operator",
  voidedAt: "2026-08-27T03:00:00.000Z",
  voidedByUserId: "11111111-1111-4111-8111-111111111111",
  voidedByName: "Operator",
  voidReason: "Duplicate of TRD-2026-0146",
  createdAt: "2026-08-27T02:04:30.000Z",
  updatedAt: "2026-08-27T03:00:00.000Z",
};

describe("DirectTradeCorrectionPanel", () => {
  it("keeps void evidence visible with reason and actor", () => {
    const html = renderToStaticMarkup(
      <DirectTradeCorrectionPanel record={record} canVoid={false} />,
    );

    expect(html).toContain("Record voided");
    expect(html).toContain("Duplicate of TRD-2026-0146");
    expect(html).toContain("Operator");
    expect(html).not.toContain(">Void record<");
  });

  it("hides the mutation from read-only users", () => {
    const activeRecord: DirectTradeRecordItem = {
      ...record,
      status: "recorded",
      voidedAt: null,
      voidedByUserId: null,
      voidedByName: null,
      voidReason: null,
    };

    const readOnlyHtml = renderToStaticMarkup(
      <DirectTradeCorrectionPanel record={activeRecord} canVoid={false} />,
    );
    const writerHtml = renderToStaticMarkup(
      <DirectTradeCorrectionPanel record={activeRecord} canVoid />,
    );

    expect(readOnlyHtml).not.toContain("Void record");
    expect(writerHtml).toContain(">Void record<");
    expect(writerHtml).toContain("documents and history remain available");
  });

  it("sends the exact correction command with its stable key", async () => {
    const fetcher = jest
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ ...record }), { status: 200 }));

    await voidDirectTradeRecord(
      fetcher,
      record.id,
      "Duplicate of TRD-2026-0146",
      "void-operation-0147",
    );

    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith(
      `/api/proxy/direct-trade-records/${record.id}/void`,
      {
        method: "PATCH",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": "void-operation-0147",
        },
        body: JSON.stringify({ reason: "Duplicate of TRD-2026-0146" }),
      },
    );
  });
});

describe("BUG-187 void completion feedback", () => {
  it("releases the guard after a successful void so a later confirm still sends", async () => {
    const guard = { current: false };
    const send = jest
      .fn()
      .mockResolvedValue(new Response("{}", { status: 200 }));

    const first = await runVoidSubmission(guard, send);
    const second = await runVoidSubmission(guard, send);

    expect(first).toEqual({ started: true, ok: true });
    expect(second).toEqual({ started: true, ok: true });
    expect(send).toHaveBeenCalledTimes(2);
    expect(guard.current).toBe(false);
  });

  it("releases the guard after a failure and reports the server message", async () => {
    const guard = { current: false };
    const send = jest
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ message: "Record already voided" }), {
          status: 409,
        }),
      );

    const outcome = await runVoidSubmission(guard, send);

    expect(outcome).toEqual({
      started: true,
      ok: false,
      message: "Record already voided",
    });
    expect(guard.current).toBe(false);
  });

  it("reports a network failure instead of swallowing it", async () => {
    const guard = { current: false };
    const send = jest.fn().mockRejectedValue(new Error("offline"));

    const outcome = await runVoidSubmission(guard, send);

    expect(outcome).toEqual({ started: true, ok: false, message: "offline" });
    expect(guard.current).toBe(false);
  });

  it("refuses to start a concurrent attempt while one is in flight", async () => {
    const guard = { current: false };
    let release: (value: Response) => void = () => {};
    const inFlight = new Promise<Response>((resolve) => {
      release = resolve;
    });

    const first = runVoidSubmission(guard, () => inFlight);
    const concurrent = await runVoidSubmission(guard, async () => {
      throw new Error("must not be sent");
    });

    expect(concurrent).toEqual({ started: false });

    release(new Response("{}", { status: 200 }));
    await expect(first).resolves.toEqual({ started: true, ok: true });
    expect(guard.current).toBe(false);
  });

  it("still offers the void action to a writer on a live record", () => {
    const html = renderToStaticMarkup(
      <DirectTradeCorrectionPanel
        record={{
          ...record,
          status: "recorded",
          voidedAt: null,
          voidedByUserId: null,
          voidedByName: null,
          voidReason: null,
        }}
        canVoid
      />,
    );

    expect(html).toContain(">Void record<");
  });
});

describe("BUG-189 restoring a voided record", () => {
  it("offers restore on a voided record to a writer", () => {
    const html = renderToStaticMarkup(
      <DirectTradeCorrectionPanel record={record} canVoid />,
    );

    expect(html).toContain("Restore record");
    expect(html).toContain("under its original number");
    // The void evidence stays visible next to the repair.
    expect(html).toContain("Duplicate of TRD-2026-0146");
  });

  it("hides restore from a read-only user", () => {
    const html = renderToStaticMarkup(
      <DirectTradeCorrectionPanel record={record} canVoid={false} />,
    );

    expect(html).toContain("Record voided");
    expect(html).not.toContain("Restore record");
  });

  it("sends the restore command to the record's own restore path", async () => {
    const fetcher = jest
      .fn()
      .mockResolvedValue(new Response("{}", { status: 200 }));

    await restoreDirectTradeRecord(
      fetcher,
      record.id,
      "Voided the original instead of the twin",
      "restore-operation-0162",
    );

    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith(
      `/api/proxy/direct-trade-records/${record.id}/restore`,
      {
        method: "PATCH",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": "restore-operation-0162",
        },
        body: JSON.stringify({ reason: "Voided the original instead of the twin" }),
      },
    );
  });
});
