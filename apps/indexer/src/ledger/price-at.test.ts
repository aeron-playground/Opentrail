import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { type CandleTimeframe, candles, type DbHandle, tokenPrices } from "@repo/db";
import { createTestDb } from "@repo/db/testing";
import { compareDecimals } from "@repo/pnl";
import { USDC } from "@repo/solana";
import { clearLedger, insertToken } from "../testing";
import { priceAt } from "./price-at";

const MINT = "made-up-mint";
const NOW = new Date("2026-12-24T12:00:00.000Z");
const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);

let handle: DbHandle;

beforeAll(async () => {
  handle = await createTestDb("indexer");
});

afterAll(async () => {
  await handle.close();
});

beforeEach(async () => {
  await clearLedger(handle.db);
  await insertToken(handle.db, MINT);
  await insertToken(handle.db, "another-mint");
});

const price = (mint: string, at: Date) => handle.db.transaction((tx) => priceAt(tx, mint, at, NOW));

async function currentPrice(priceUsd: string, updatedAt: Date, mint = MINT) {
  await handle.db.insert(tokenPrices).values({ mint, priceUsd, updatedAt });
}

async function candle(timeframe: CandleTimeframe, start: string, close: string, mint = MINT) {
  await handle.db.insert(candles).values({
    mint,
    timeframe,
    bucketStart: new Date(start),
    open: "1",
    high: "100",
    low: "1",
    close,
    volumeUsd: "0",
  });
}

function expectPrice(actual: string | null, expected: string) {
  expect(actual).not.toBeNull();
  expect(compareDecimals(actual ?? "0", expected)).toBe(0);
}

describe("priceAt", () => {
  test("a USDC is a dollar, without asking the database", async () => {
    expect(await price(USDC.mint, minutesAgo(9_999))).toBe("1");
  });

  test("takes the current price for something that just happened", async () => {
    await currentPrice("0.0000123", minutesAgo(1));
    await candle("15m", "2026-12-24T11:45:00Z", "7");
    expectPrice(await price(MINT, minutesAgo(5)), "0.0000123");
  });

  test("a block time slightly ahead of our clock is still now", async () => {
    await currentPrice("2", minutesAgo(0));
    expectPrice(await price(MINT, new Date(NOW.getTime() + 2_000)), "2");
  });

  test("takes the candle of that moment for something older, not today's price", async () => {
    await currentPrice("2", minutesAgo(1));
    await candle("15m", "2026-12-24T11:45:00Z", "7");
    expectPrice(await price(MINT, minutesAgo(6)), "7");
  });

  test("takes the candle when the current price is too old to trust", async () => {
    await currentPrice("2", minutesAgo(6));
    await candle("15m", "2026-12-24T11:45:00Z", "7");
    expectPrice(await price(MINT, minutesAgo(1)), "7");
  });

  test("takes the shortest candle that covers the moment", async () => {
    const at = new Date("2026-12-24T09:20:00Z");
    await candle("1d", "2026-12-24T00:00:00Z", "4");
    expectPrice(await price(MINT, at), "4");
    await candle("4h", "2026-12-24T08:00:00Z", "3");
    expectPrice(await price(MINT, at), "3");
    await candle("1h", "2026-12-24T09:00:00Z", "2");
    expectPrice(await price(MINT, at), "2");
    await candle("15m", "2026-12-24T09:15:00Z", "1.5");
    expectPrice(await price(MINT, at), "1.5");
  });

  test("a candle covers its first moment, and not the one after its last", async () => {
    await candle("1h", "2026-12-24T09:00:00Z", "2");
    expectPrice(await price(MINT, new Date("2026-12-24T09:00:00.000Z")), "2");
    expectPrice(await price(MINT, new Date("2026-12-24T09:59:59.999Z")), "2");
    expect(await price(MINT, new Date("2026-12-24T10:00:00.000Z"))).toBeNull();
    expect(await price(MINT, new Date("2026-12-24T08:59:59.999Z"))).toBeNull();
  });

  test("never takes another token's price", async () => {
    await currentPrice("2", minutesAgo(1), "another-mint");
    await candle("1d", "2026-12-24T00:00:00Z", "4", "another-mint");
    expect(await price(MINT, minutesAgo(1))).toBeNull();
  });
});
