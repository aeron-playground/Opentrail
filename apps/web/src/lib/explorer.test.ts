import { expect, test } from "bun:test";
import { explorerUrl } from "./explorer";

test("a transaction's page on the explorer", () => {
  expect(explorerUrl("5h6xBEauJ3PK6SWC")).toBe("https://solscan.io/tx/5h6xBEauJ3PK6SWC");
});
