import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { DbHandle } from "../client";
import { postgresErrorCode, UNIQUE_VIOLATION } from "../errors";
import { createTestDb } from "../testing";
import { swapIntents } from "./swap-intents";
import { type NewTrade, trades } from "./trades";
import { users } from "./users";

const CHECK_VIOLATION = "23514";
const FOREIGN_KEY_VIOLATION = "23503";

let handle: DbHandle;
let userId: string;

beforeAll(async () => {
  handle = await createTestDb();
});

afterAll(async () => {
  await handle.close();
});

beforeEach(async () => {
  await handle.db.delete(trades);
  await handle.db.delete(swapIntents);
  await handle.db.delete(users);
  const [user] = await handle.db
    .insert(users)
    .values({ privyDid: "did:privy:maya", walletAddress: "made-up-wallet", username: "maya" })
    .returning();
  if (!user) throw new Error("insert returned no row");
  userId = user.id;
});

function buy(overrides: Partial<NewTrade> = {}): NewTrade {
  return {
    userId,
    walletAddress: "made-up-wallet",
    signature: "made-up-signature",
    slot: 1n,
    blockTime: new Date("2026-12-24T10:00:00.000Z"),
    side: "buy",
    tokenMint: "made-up-mint",
    tokenAmountRaw: 100_000_000n,
    quoteMint: "made-up-usdc",
    quoteAmountRaw: 50_000_000n,
    usdValueMicro: 50_000_000n,
    valuation: "exact",
    source: "external",
    ...overrides,
  };
}

async function insertError(values: NewTrade): Promise<string | undefined> {
  try {
    await handle.db.insert(trades).values(values);
    return undefined;
  } catch (error) {
    return postgresErrorCode(error);
  }
}

describe("trades", () => {
  test("starts without a fee, an intent, a result or a place in the block", async () => {
    const [row] = await handle.db.insert(trades).values(buy()).returning();

    expect(row).toMatchObject({
      feeUsdcMicro: 0n,
      intentId: null,
      realizedPnlMicro: null,
      indexInBlock: null,
    });
  });

  test("keeps every digit of 40-digit amounts, and the slot, as bigint", async () => {
    const huge = 10n ** 40n - 1n;
    const [row] = await handle.db
      .insert(trades)
      .values(buy({ tokenAmountRaw: huge, quoteAmountRaw: huge, slot: 9_007_199_254_740_993n }))
      .returning();

    expect(row?.tokenAmountRaw).toBe(huge);
    expect(row?.quoteAmountRaw).toBe(huge);
    expect(row?.slot).toBe(9_007_199_254_740_993n);
  });

  test("stores a transaction once per user and token", async () => {
    await handle.db.insert(trades).values(buy());

    expect(await insertError(buy())).toBe(UNIQUE_VIOLATION);
    expect(await insertError(buy({ side: "sell" }))).toBe(UNIQUE_VIOLATION);
    // A swap between two tokens is a sale of one and a buy of the other.
    expect(await insertError(buy({ side: "sell", tokenMint: "another" }))).toBeUndefined();
  });

  test("keeps the result of a sale, a loss too", async () => {
    const [row] = await handle.db
      .insert(trades)
      .values(buy({ side: "sell", realizedPnlMicro: -1_250_000n }))
      .returning();
    expect(row?.realizedPnlMicro).toBe(-1_250_000n);
  });

  test.each<[string, Partial<NewTrade>]>([
    ["no tokens", { tokenAmountRaw: 0n }],
    ["nothing on the other side", { quoteAmountRaw: 0n }],
    ["a negative value", { usdValueMicro: -1n }],
    ["a negative fee", { feeUsdcMicro: -1n }],
    ["a negative place in the block", { indexInBlock: -1 }],
    ["a buy with a result", { realizedPnlMicro: 1n }],
    ["a side that doesn't exist", { side: "hold" as "buy" }],
    ["a valuation that doesn't exist", { valuation: "guess" as "exact" }],
    ["a source that doesn't exist", { source: "elsewhere" as "app" }],
  ])("refuses %s", async (_, overrides) => {
    expect(await insertError(buy(overrides))).toBe(CHECK_VIOLATION);
  });

  test("belongs to a user, and names only an intent that exists", async () => {
    const nobody = Bun.randomUUIDv7();
    expect(await insertError(buy({ userId: nobody }))).toBe(FOREIGN_KEY_VIOLATION);
    expect(await insertError(buy({ intentId: nobody }))).toBe(FOREIGN_KEY_VIOLATION);
  });
});
