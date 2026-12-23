import { describe, expect, test } from "bun:test";
import { fakeQuote } from "../../test/fake-api";
import { costInSol, costInUsd, tradeWords } from "./trade-words";

const JUP = { mint: "JUP", symbol: "JUP", decimals: 6 };

// A cost is never more than what the screen said.
test.each([
  [1n, "Less than $0.01"],
  [9_999n, "Less than $0.01"],
  [10_000n, "$0.01"],
  [10_001n, "$0.02"],
  [100_000n, "$0.10"],
])("a cost of %d micro-dollars is %s", (micro, words) => {
  expect(costInUsd(micro)).toBe(words);
});

test("a cost in SOL is told in dollars, or in SOL without its price", () => {
  // 754,475 lamports at $58.99 is $0.04451.
  expect(costInSol(754_475n, "58.99")).toBe("$0.05");
  expect(costInSol(754_475n, null)).toBe("0.000754475 SOL");
});

describe("tradeWords", () => {
  test("a buy", () => {
    const quote = fakeQuote({ side: "buy", mint: "JUP", amountRaw: "25001000" });
    expect(tradeWords(quote, JUP)).toEqual({
      // Paid is rounded up, received is rounded down.
      gives: "$25.01",
      getsAbout: "122.99 JUP",
      getsLeast: "122.37 JUP",
      price: "$0.2025",
    });
  });

  test("a sell shows every digit of what leaves the wallet", () => {
    const quote = fakeQuote(
      { side: "sell", mint: "JUP", amountRaw: "1204500001" },
      { expectedOutRaw: "122999999", minOutRaw: "122379999", feeUsdcMicro: "100000" },
    );
    expect(tradeWords(quote, JUP)).toMatchObject({
      gives: "1,204.500001 JUP",
      // After our fee: 122.899999 and 122.279999.
      getsAbout: "$122.89",
      getsLeast: "$122.27",
    });
  });
});
