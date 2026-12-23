import { describe, expect, test } from "bun:test";
import { SOL_FEE_RESERVE_LAMPORTS, SOL_LOW_LAMPORTS } from "@repo/shared";
import { SOL, USDC } from "@repo/solana";
import {
  amountText,
  impactCost,
  impactPercent,
  localDecimalSign,
  parseAmount,
  priceOf,
  problemWith,
  receives,
  shareOf,
  solCaution,
  spendable,
  wholeCents,
} from "./amount";

const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";

describe("parseAmount", () => {
  test.each<[string, number, bigint | null]>([
    ["100", 6, 100_000_000n],
    ["0.5", 6, 500_000n],
    [".5", 6, 500_000n],
    ["5.", 6, 5_000_000n],
    [" 7 ", 6, 7_000_000n],
    ["0", 6, 0n],
    ["0.000001", 6, 1n],
    // More digits than a JS number can hold.
    ["9007199254740993.123456789", 9, 9_007_199_254_740_993_123_456_789n],
    ["12", 0, 12n],
    ["", 6, null],
    [".", 6, null],
    ["1.2.3", 6, null],
    ["1.2345678", 6, null],
    ["-1", 6, null],
    ["1e3", 6, null],
    ["$5", 6, null],
    ["1 000", 6, null],
  ])("reads %p with %d decimals as %p", (text, decimals, expected) => {
    expect(parseAmount(text, decimals, ".")).toBe(expected);
  });

  // A phone's keypad writes the sign of its own country, and people paste both kinds.
  test.each<[string, "." | ",", bigint | null]>([
    ["0,5", ",", 500_000n],
    ["0,5", ".", 500_000n],
    ["0.5", ",", 500_000n],
    ["1,125", ",", 1_125_000n],
    ["1.125", ".", 1_125_000n],
    ["0,125", ".", 125_000n],
    // A thousand to one person, one to another: never guess.
    ["1,000", ".", null],
    ["1.000", ",", null],
    ["250,000", ".", null],
    ["1,000.50", ".", null],
    ["1.000,50", ",", null],
  ])("reads %p where the decimal sign is %p as %p", (text, sign, expected) => {
    expect(parseAmount(text, 6, sign)).toBe(expected);
  });
});

test.each([
  ["en-US", "."],
  ["de-DE", ","],
  ["fr-FR", ","],
  // Neither "." nor ",": a keypad there writes one of the two, and both are read.
  ["ar-EG", "."],
])("in %s the decimal sign is %p", (locale, sign) => {
  expect(localDecimalSign(locale) as string).toBe(sign);
});

describe("amountText", () => {
  test.each([
    [1_204_500_000n, 6, "1204.5"],
    [1n, 9, "0.000000001"],
    [1_125n, 3, "1.125"],
    [0n, 5, "0"],
  ])("writes %p with %d decimals as %p", (raw, decimals, expected) => {
    expect(amountText(raw, decimals, ".")).toBe(expected);
  });

  test.each([".", ","] as const)("comes back as the same amount where the sign is %p", (sign) => {
    for (const decimals of [3, 5, 6, 9]) {
      for (const raw of [1n, 1_125n, 1_000_000n, 123_456_789_012_345n]) {
        expect(parseAmount(amountText(raw, decimals, sign), decimals, sign)).toBe(raw);
      }
    }
  });
});

describe("what can be spent", () => {
  const balances = { usdc: 412_083_412n, sol: 20_000_000n, token: 77n };

  test("a buy spends USDC, whatever the token", () => {
    expect(spendable("buy", JUP, balances)).toBe(412_083_412n);
    expect(spendable("buy", SOL.mint, balances)).toBe(412_083_412n);
  });

  test("a sell spends the token", () => {
    expect(spendable("sell", JUP, balances)).toBe(77n);
  });

  test("selling SOL keeps 0.01 SOL for network fees", () => {
    expect(spendable("sell", SOL.mint, balances)).toBe(10_000_000n);
    for (const sol of [10_000_000n, 7_000_000n, 0n]) {
      expect(spendable("sell", SOL.mint, { ...balances, sol })).toBe(0n);
    }
  });

  test("the most expensive sale of all SOL still leaves enough to trade", () => {
    // The signature, the highest priority fee at the most units, and four new accounts.
    const mostUsed = 5_000n + 1_400_000n + 4n * 754_475n;
    expect(SOL_LOW_LAMPORTS - mostUsed).toBeGreaterThanOrEqual(SOL_FEE_RESERVE_LAMPORTS);
  });

  test("a share is rounded down, and 100% is every last unit", () => {
    expect(shareOf(101n, 50)).toBe(50n);
    expect(shareOf(101n, 25)).toBe(25n);
    expect(shareOf(123_456_789_012_345_679n, 100)).toBe(123_456_789_012_345_679n);
  });

  test("Max on a buy is whole cents, never more than there is", () => {
    expect(wholeCents(412_083_412n)).toBe(412_080_000n);
    expect(wholeCents(9_999n)).toBe(0n);
    expect(wholeCents(BigInt(10 ** USDC.decimals))).toBe(1_000_000n);
  });
});

describe("problemWith", () => {
  test.each<[string, Parameters<typeof problemWith>[0], ReturnType<typeof problemWith>]>([
    ["a buy under $1", { side: "buy", amountRaw: 999_999n, spendableRaw: 5_000_000n }, "too_small"],
    [
      "a buy of exactly $1, with exactly enough of both",
      { side: "buy", amountRaw: 1_000_000n, spendableRaw: 1_000_000n },
      null,
    ],
    ["one unit too much", { side: "sell", amountRaw: 78n, spendableRaw: 77n }, "not_enough"],
    // Its worth depends on the price, which the API knows.
    ["a tiny sell", { side: "sell", amountRaw: 1n, spendableRaw: 77n }, null],
  ])("%s", (_, trade, expected) => {
    expect(problemWith(trade)).toBe(expected);
  });
});

describe("what a trade leaves for network fees", () => {
  const caution = (
    solLamports: bigint,
    changes: Partial<Parameters<typeof solCaution>[0]["quote"]> = {},
  ) =>
    solCaution({
      solLamports,
      quote: {
        side: "buy",
        mint: JUP,
        inAmountRaw: "100000000",
        networkFeeLamports: "10000",
        accountRentLamports: "0",
        ...changes,
      },
    });
  const newAccount = { accountRentLamports: "754475" };

  test("enough", () => {
    expect(caution(20_000_000n, newAccount)).toBeNull();
    expect(caution(10_000_000n, newAccount)).toBeNull();
    expect(caution(10_000_000n, { side: "sell" })).toBeNull();
  });

  test("low: below 0.01 SOL now, with enough left for the next trade", () => {
    expect(caution(9_999_999n)).toBe("low");
    expect(caution(7_000_000n, newAccount)).toBe("low");
    expect(caution(5_010_000n)).toBe("low");
  });

  test("the next trade is refused: too little is left after the fee and the new accounts", () => {
    expect(caution(5_009_999n)).toBe("stops_next");
    expect(caution(5_500_000n)).toBe("low");
    expect(caution(5_500_000n, newAccount)).toBe("stops_next");
    expect(caution(5_500_000n, { ...newAccount, side: "sell" })).toBe("stops_next");
  });

  test("buying SOL is what helps, so it's never warned about", () => {
    expect(caution(5_000_000n, { mint: SOL.mint })).toBeNull();
  });

  test("selling SOL also uses what is sold", () => {
    const sale = { side: "sell", mint: SOL.mint, inAmountRaw: "10000000" } as const;
    expect(caution(20_000_000n, sale)).toBeNull();
    expect(caution(15_009_999n, sale)).toBe("stops_next");
  });
});

describe("what a quote means", () => {
  const buy = {
    side: "buy",
    inAmountRaw: "100000000",
    expectedOutRaw: "122990000",
    minOutRaw: "122370000",
    feeUsdcMicro: "100000",
  } as const;
  const sell = {
    side: "sell",
    inAmountRaw: "100000000",
    expectedOutRaw: "50250000",
    minOutRaw: "50000000",
    feeUsdcMicro: "50000",
  } as const;

  test("a buy receives what the swap gives: the fee was taken before it", () => {
    expect(receives(buy)).toEqual({ expected: 122_990_000n, least: 122_370_000n });
  });

  test("a sell receives what the swap gives, minus the fee taken after it", () => {
    expect(receives(sell)).toEqual({ expected: 50_200_000n, least: 49_950_000n });
  });

  test("the price is for one token, and leaves the fee out", () => {
    // $99.90 for 122.99 tokens.
    expect(priceOf(buy, 6)).toBe("0.812261159444");
    expect(priceOf(sell, 6)).toBe("0.5025");
    // The same trade with a token of 9 decimals.
    expect(priceOf({ ...buy, expectedOutRaw: "1000000000" }, 9)).toBe("99.9");
  });

  test("has no price when it gives nothing", () => {
    expect(priceOf({ ...buy, expectedOutRaw: "0" }, 6)).toBeNull();
  });
});

describe("what a price impact costs", () => {
  const cost = (side: "buy" | "sell", inRaw: string, outRaw: string, priceImpactBps: number) =>
    impactCost({ side, inAmountRaw: inRaw, expectedOutRaw: outRaw, priceImpactBps });

  test.each<[string, bigint | null, bigint | null]>([
    ["a buy: its share of what goes in", cost("buy", "500000000", "1", 720), 36_000_000n],
    // $464 is what is left after 7.2% of $500.
    [
      "a sell: what is missing from what comes out",
      cost("sell", "1", "464000000", 720),
      36_000_000n,
    ],
    ["a buy is rounded up", cost("buy", "1000001", "1", 1), 101n],
    ["a sell is rounded up", cost("sell", "1", "1", 500), 1n],
    ["no impact costs nothing", cost("buy", "500000000", "1", 0), 0n],
    ["just under all of it", cost("sell", "1", "1", 9_999), 9_999n],
    ["all of it can't be told", cost("buy", "500000000", "1", 10_000), null],
    ["more than all of it can't either", cost("sell", "1", "1", 12_000), null],
  ])("%s", (_, told, expected) => {
    expect(told).toBe(expected);
  });

  test.each([
    [500, 5],
    [501, 6],
    [720, 8],
    [800, 8],
    [801, 9],
  ])("%i basis points are accepted as up to %i percent", (bps, percent) => {
    expect(impactPercent(bps)).toBe(percent);
  });
});
