import { buildAutocompleteRequestUrl, isLatestAutocompleteRun } from "./autocomplete-select";

describe("autocomplete request ordering", () => {
  it("does not allow an older response to replace a newer query", () => {
    expect(isLatestAutocompleteRun(2, 1)).toBe(false);
    expect(isLatestAutocompleteRun(2, 2)).toBe(true);
    expect(isLatestAutocompleteRun(undefined, 1)).toBe(false);
  });

  it("queries the server instead of relying on a fixed initial catalog page", () => {
    expect(
      buildAutocompleteRequestUrl(
        "/api/proxy/products?limit=50&offset=0",
        "substitute outside first page",
      ),
    ).toBe(
      "/api/proxy/products?limit=50&offset=0&q=substitute%20outside%20first%20page",
    );
  });
});
