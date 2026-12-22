import { describe, expect, test } from "bun:test";
import { SOL, USDC } from "@repo/solana";
import {
  amountText,
  localDecimalSign,
  parseAmount,
  priceOf,
  problemWith,
  receives,
  shareOf,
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

  test("selling SOL keeps 0.005 SOL for network fees", () => {
    expect(spendable("sell", SOL.mint, balances)).toBe(15_000_000n);
    expect(spendable("sell", SOL.mint, { ...balances, sol: 4_000_000n })).toBe(0n);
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
  const enoughSol = 5_000_000n;
  test.each<[string, Parameters<typeof problemWith>[0], ReturnType<typeof problemWith>]>([
    [
      "a buy under $1",
      { side: "buy", amountRaw: 999_999n, spendableRaw: 5_000_000n, solLamports: enoughSol },
      "too_small",
    ],
    [
      "a buy of exactly $1, with exactly enough of both",
      { side: "buy", amountRaw: 1_000_000n, spendableRaw: 1_000_000n, solLamports: enoughSol },
      null,
    ],
    [
      "one unit too much",
      { side: "sell", amountRaw: 78n, spendableRaw: 77n, solLamports: enoughSol },
      "not_enough",
    ],
    [
      "one lamport too little for the network fee",
      { side: "sell", amountRaw: 77n, spendableRaw: 77n, solLamports: enoughSol - 1n },
      "needs_sol",
    ],
    // Its worth depends on the price, which the API knows.
    [
      "a tiny sell",
      { side: "sell", amountRaw: 1n, spendableRaw: 77n, solLamports: enoughSol },
      null,
    ],
  ])("%s", (_, trade, expected) => {
    expect(problemWith(trade)).toBe(expected);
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
