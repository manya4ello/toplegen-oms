/** @jest-environment jsdom */
import { useState } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { jsonResponse } from "@/test-support/dom-shims.test";
import { DirectTradePurchaseCurrency, DirectTradeSupplierField } from "./direct-trade-draft-fields";

jest.mock("@/components/providers", () => ({ useLocale: () => ({ locale: "en" }) }));

it("links the chosen supplier ID and preserves typed document names without guessing an ID", async () => {
  const original = global.fetch;
  const companies = [
    { id: "supplier-a", taxId: "First", isActive: true, roles: ["supplier"] },
    { id: "supplier-b", taxId: "Second", isActive: true, roles: ["supplier"] },
    { id: "buyer-only", taxId: "Buyer", isActive: true, roles: ["customer"] },
    { id: "disabled", taxId: "Disabled", isActive: false, roles: ["supplier"] },
  ].map(company => ({ ...company, displayName: "Synthetic Co" }));
  global.fetch = jest.fn().mockImplementation(() => Promise.resolve(jsonResponse({ items: companies })));
  function Form() {
    const [value, setValue] = useState({ id: "", name: "" });
    return <><DirectTradeSupplierField label="Supplier" placeholder="Search" value={value.id} name={value.name}
      onChange={(id, name) => setValue({ id, name })} /><output data-testid="selection">{JSON.stringify(value)}</output></>;
  }
  try {
    const user = userEvent.setup({ delay: null });
    render(<Form />);
    const field = screen.getByRole("combobox", { name: "Supplier" });
    await user.type(field, "Synthetic Co");
    expect(screen.getByTestId("selection").textContent).toBe(JSON.stringify({ id: "", name: "Synthetic Co" }));
    const second = await screen.findByRole("option", { name: /Second/ });
    expect(screen.getAllByRole("option")).toHaveLength(2);
    await user.click(second);
    expect(screen.getByTestId("selection").textContent).toBe(JSON.stringify({ id: "supplier-b", name: "Synthetic Co" }));
    expect(global.fetch).toHaveBeenCalledWith(expect.stringContaining("roles=supplier"), expect.any(Object));
  } finally { global.fetch = original; }
});

it("offers configured purchase currencies with a blank initial value", async () => {
  render(<DirectTradePurchaseCurrency label="Purchase currency" codes={["EUR", "ILS"]} value="" onChange={() => {}} />);
  const field = screen.getByRole("combobox", { name: "Purchase currency" }) as HTMLInputElement;
  expect(field.value).toBe("");
  await userEvent.click(field);
  expect(screen.getAllByRole("option").map(option => option.textContent)).toEqual(["EUR", "ILS"]);
});

it("keeps unknown currency blank, preserves a saved code, and retries the directory", async () => {
  const original = global.fetch;
  global.fetch = jest.fn().mockRejectedValueOnce(new Error("unavailable"))
    .mockResolvedValueOnce(jsonResponse({ currencies: [{ code: "ILS" }] }));
  try {
    const user = userEvent.setup({ delay: null });
    const { rerender } = render(<DirectTradePurchaseCurrency label="Purchase currency" codes={[]} value="" onChange={() => {}} />);
    const field = screen.getByRole("combobox", { name: "Purchase currency" }) as HTMLInputElement;
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(field.value).toBe("");
    await user.click(screen.getByRole("button", { name: "Reload currencies" }));
    expect(field.value).toBe("");
    rerender(<DirectTradePurchaseCurrency label="Purchase currency" codes={[]} value="USD" onChange={() => {}} />);
    expect(field.value).toBe("USD");
    await user.click(screen.getByRole("button", { name: "Reload currencies" }));
    await user.click(field);
    expect(await screen.findByRole("option", { name: "ILS" })).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(field.value).toBe("USD");
  } finally { global.fetch = original; }
});
