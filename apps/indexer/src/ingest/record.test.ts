import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import {
  BALANCE_CHANGED_CHANNEL,
  candles,
  createDb,
  type DbHandle,
  positions,
  swapIntents,
  trades,
  transfers,
} from "@repo/db";
import { createTestDb, testDatabaseUrl } from "@repo/db/testing";
import { SOL, USDC } from "@repo/solana";
import { asc, sql } from "drizzle-orm";
import { clearLedger, insertToken, insertUser, loadFixture } from "../testing";
import { type NormalizedTx, normalizeRpcTransaction } from "./normalize-rpc";
import { recordTransaction } from "./record";

// Real mainnet accounts from the fixtures (public data). The users owning them are made up.
const USDC_SENDER = "2yhXwyfiELyF336sY6JTWcPxGb3MFuFsQmZbXA6W2upZ";
const USDC_RECEIVER = "7uTT8Xi5RWXzy7h9XL244GRgEycDYDhLjr3ZyNdXi8pZ";
const SOL_SENDER = "AxiomRXZAq1Jgjj9pHmNqVP7Lhu67wLXZJZbaK87TTSk";
const SOL_RECEIVER = "CaSoKH6ivzKpV5rZ2WHrhwAesDiVktA9FNADSNrpFJj2";
const BUYER = "5g1mPDQMYUc7ic4DwaSGHkvgdykbFZsjiswR8eKfdn8E";
const SWAPPER = "haqq6qnVBCZt97amh9VUFZRFCkD6NJxoYifacCuqqqq";
const FAILED_PAYER = "CA59n4oZNMEdzRPJWjjVEN5SL2kvhkasRMP73SNYh6x4";
const MEW = "MEW1gQWJ3nEXg2qgERiKu7FAFj79PHvQVREQUzScPP5";
// The two tokens of the swap without USDC.
const SWAPPED = "A81xn4rTav8SaYRW9M7NrV446XAh7RowGq7m6ox7pump";
const SWAPPED_FOR = "SPCXxcqXj6e5dJDVNovHN8744zkbhM2bYudU45BimGb";

let handle: DbHandle;
let notified: string[];
let marker: PromiseWithResolvers<void>;

beforeAll(async () => {
  handle = await createTestDb("indexer");
  await handle.listen(BALANCE_CHANGED_CHANNEL, (payload) => {
    if (payload === "marker") {
      marker.resolve();
    } else {
      notified.push(payload);
    }
  });
});

afterAll(async () => {
  await handle.close();
});

beforeEach(async () => {
  await clearLedger(handle.db);
  notified = [];
  marker = Promise.withResolvers();
});

// Notifications arrive in order, so once the marker is in, every earlier one is too.
async function notificationsSoFar(): Promise<string[]> {
  await handle.db.execute(sql`select pg_notify(${BALANCE_CHANGED_CHANNEL}, 'marker')`);
  await marker.promise;
  return notified;
}

const fixture = async (name: string) => normalizeRpcTransaction(await loadFixture(name));
const save = (normalized: NormalizedTx) =>
  handle.db.transaction((tx) => recordTransaction(tx, normalized));
const record = async (name: string) => save(await fixture(name));

const nothing = { trades: 0, transfers: 0, usersNotified: 0, gaps: [] };

// The price of a token on one day; most fixtures are from the 24th of December.
async function priceOnTheDay(mint: string, close: string, day = "2026-12-24") {
  await insertToken(handle.db, mint);
  const values = { open: close, high: close, low: close, close, volumeUsd: "0" };
  const bucketStart = new Date(`${day}T00:00:00Z`);
  await handle.db.insert(candles).values({ mint, timeframe: "1d", bucketStart, ...values });
}

describe("recordTransaction", () => {
  test("saves a USDC deposit, worth its amount in micro-USDC, and tells the receiver", async () => {
    const receiver = await insertUser(handle.db, USDC_RECEIVER);

    expect(await record("transfer-usdc")).toEqual({ ...nothing, transfers: 1, usersNotified: 1 });

    expect(await handle.db.select().from(transfers)).toEqual([
      {
        id: expect.any(String),
        userId: receiver,
        walletAddress: USDC_RECEIVER,
        signature:
          "3AeyuLVPMr53xVWnf1jLsnFCCAtRTUBCtF9yQMAK5iTTxBXZAXeg345HnGutQs6asRs7d1d9BaQrjnsH71ZAUrs4",
        slot: 450_787_941n,
        indexInBlock: 781,
        blockTime: new Date(1_790_456_075_000),
        direction: "in",
        mint: USDC.mint,
        amountRaw: 50_000_000n,
        counterparty: USDC_SENDER,
        kind: "deposit",
        usdValueMicro: 50_000_000n,
        createdAt: expect.any(Date),
      },
    ]);
    expect(await notificationsSoFar()).toEqual([receiver]);
  });

  test("USDC is cash: it's in the ledger, but it isn't a position", async () => {
    await insertUser(handle.db, USDC_RECEIVER);
    await record("transfer-usdc");
    expect(await handle.db.$count(positions)).toBe(0);
  });

  test("saves a SOL deposit without a value when we don't know the price", async () => {
    await insertUser(handle.db, SOL_RECEIVER);

    await record("transfer-sol");

    expect(await handle.db.select().from(transfers)).toMatchObject([
      { mint: SOL.mint, amountRaw: 9_402_371n, counterparty: SOL_SENDER, usdValueMicro: null },
    ]);
    expect(await handle.db.select().from(positions)).toMatchObject([
      { tokenMint: SOL.mint, quantityRaw: 9_402_371n, costBasisMicro: 0n },
    ]);
  });

  test("a buy made in the app is saved with its fee and the swap we built", async () => {
    const buyer = await insertUser(handle.db, BUYER);
    const normalized = await fixture("buy-with-usdc");
    const [intent] = await handle.db
      .insert(swapIntents)
      .values({
        userId: buyer,
        side: "buy",
        inputMint: USDC.mint,
        outputMint: MEW,
        inAmountRaw: 2_768_845n,
        expectedOutRaw: 1n,
        minOutRaw: 1n,
        feeBps: 10,
        feeUsdcMicro: 2_768n,
        provider: "jupiter",
        messageHash: "0".repeat(64),
        lastValidBlockHeight: 1n,
        signature: normalized.signature,
        expiresAt: new Date(0),
      })
      .returning();

    expect(await save(normalized)).toMatchObject({ trades: 1, transfers: 1, usersNotified: 1 });

    expect(await handle.db.select().from(trades)).toEqual([
      {
        id: expect.any(String),
        userId: buyer,
        walletAddress: BUYER,
        signature: normalized.signature,
        slot: 485_473_894n,
        indexInBlock: 25,
        blockTime: new Date(1_798_131_758_000),
        side: "buy",
        tokenMint: MEW,
        tokenAmountRaw: 996_506_341n,
        quoteMint: USDC.mint,
        quoteAmountRaw: 2_768_845n,
        usdValueMicro: 2_768_845n,
        feeUsdcMicro: 2_768n,
        valuation: "exact",
        source: "app",
        intentId: intent?.id ?? "",
        realizedPnlMicro: null,
        createdAt: expect.any(Date),
      },
    ]);
    expect(await handle.db.select().from(transfers)).toMatchObject([
      { kind: "network_fee", direction: "out", mint: SOL.mint, amountRaw: 10_146n },
    ]);
    expect(
      await handle.db.select().from(positions).orderBy(asc(positions.tokenMint)),
    ).toMatchObject([
      { tokenMint: MEW, quantityRaw: 996_506_341n, costBasisMicro: 2_768_845n },
      { tokenMint: SOL.mint, quantityRaw: 0n, costBasisMicro: 0n },
    ]);
  });

  test("a trade made in the app is never doubted, whatever a price says", async () => {
    const buyer = await insertUser(handle.db, BUYER);
    // As if the price source was wrong: 9.965 tokens for $2.77 would be worth $9,965.
    await priceOnTheDay(MEW, "1000");
    const normalized = await fixture("buy-with-usdc");

    await save({ ...normalized, signature: "made-up-outside" });
    expect(await handle.db.$count(trades)).toBe(0);

    await handle.db.insert(swapIntents).values({
      userId: buyer,
      side: "buy",
      inputMint: USDC.mint,
      outputMint: MEW,
      inAmountRaw: 2_768_845n,
      expectedOutRaw: 1n,
      minOutRaw: 1n,
      provider: "jupiter",
      messageHash: "0".repeat(64),
      lastValidBlockHeight: 1n,
      signature: normalized.signature,
      expiresAt: new Date(0),
    });
    await save(normalized);
    expect(await handle.db.select().from(trades)).toMatchObject([
      { source: "app", side: "buy", usdValueMicro: 2_768_845n },
    ]);
  });

  test("the same trade made outside the app says so", async () => {
    await insertUser(handle.db, BUYER);
    await record("buy-with-usdc");
    expect(await handle.db.select().from(trades)).toMatchObject([
      { source: "external", intentId: null, feeUsdcMicro: 0n, usdValueMicro: 2_768_845n },
    ]);
  });

  test("a swap we built for someone else doesn't count as this person's", async () => {
    await insertUser(handle.db, BUYER);
    const other = await insertUser(handle.db, "another-wallet");
    const normalized = await fixture("buy-with-usdc");
    await handle.db.insert(swapIntents).values({
      userId: other,
      kind: "withdraw",
      inputMint: USDC.mint,
      outputMint: USDC.mint,
      inAmountRaw: 1n,
      messageHash: "0".repeat(64),
      lastValidBlockHeight: 1n,
      signature: normalized.signature,
      expiresAt: new Date(0),
    });
    await save(normalized);
    expect(await handle.db.select().from(trades)).toMatchObject([{ source: "external" }]);
  });

  test("a swap without USDC is a sale and a buy of the same estimated value", async () => {
    await insertUser(handle.db, SWAPPER);
    // Both have a price: the token that was sold decides. 0.134028 of the other one is $26.81.
    await priceOnTheDay(SWAPPED, "0.000005");
    await priceOnTheDay(SWAPPED_FOR, "200");

    expect(await record("swap-token-for-token")).toMatchObject({ trades: 2, transfers: 2 });

    // 5,035,710.828357 tokens at $0.000005.
    const same = { usdValueMicro: 25_178_554n, valuation: "estimated", source: "external" };
    expect(await handle.db.select().from(trades).orderBy(asc(trades.side))).toMatchObject([
      { side: "buy", tokenMint: SWAPPED_FOR, quoteMint: SWAPPED, ...same },
      { side: "sell", tokenMint: SWAPPED, quoteMint: SWAPPED_FOR, ...same },
    ]);
  });

  test("the bought token's price counts when the sold one has none", async () => {
    await insertUser(handle.db, SWAPPER);
    await priceOnTheDay(SWAPPED_FOR, "200");
    await record("swap-token-for-token");
    expect(await handle.db.select().from(trades)).toMatchObject([
      { usdValueMicro: 26_805_600n },
      { usdValueMicro: 26_805_600n },
    ]);
  });

  test("a swap we can't price at all is two transfers", async () => {
    await insertUser(handle.db, SWAPPER);

    expect(await record("swap-token-for-token")).toMatchObject({ trades: 0, transfers: 4 });

    const rows = await handle.db.select().from(transfers);
    expect(rows).toContainEqual(
      expect.objectContaining({
        direction: "out",
        kind: "other",
        mint: SWAPPED,
        amountRaw: 5_035_710_828_357n,
        usdValueMicro: null,
      }),
    );
    expect(rows).toContainEqual(
      expect.objectContaining({
        direction: "in",
        kind: "other",
        mint: SWAPPED_FOR,
        amountRaw: 134_028n,
      }),
    );
  });

  test("a deposit counts at the price of the day it arrived, not today's", async () => {
    await insertUser(handle.db, SOL_RECEIVER);
    await priceOnTheDay(SOL.mint, "150", "2026-09-26");
    await record("transfer-sol");
    // 0.009402371 SOL at $150.
    expect(await handle.db.select().from(transfers)).toMatchObject([{ usdValueMicro: 1_410_356n }]);
    expect(await handle.db.select().from(positions)).toMatchObject([
      { quantityRaw: 9_402_371n, costBasisMicro: 1_410_356n },
    ]);
  });

  test("fees and tips have a value too", async () => {
    await insertUser(handle.db, SWAPPER);
    await priceOnTheDay(SOL.mint, "150");
    await record("swap-token-for-token");
    // The tip of 0.0002 SOL is 3 cents, the fee of 0.000124959 SOL is $0.018744.
    const rows = await handle.db.select().from(transfers);
    const values = Object.fromEntries(rows.map((row) => [row.amountRaw, row.usdValueMicro]));
    expect(values).toMatchObject({ "200000": 30_000n, "124959": 18_744n });
  });

  test("a failed transaction saves only its fee", async () => {
    await insertUser(handle.db, FAILED_PAYER);
    expect(await record("failed")).toMatchObject({ trades: 0, transfers: 1 });
    expect(await handle.db.select().from(transfers)).toMatchObject([
      { kind: "network_fee", amountRaw: 7_327n },
    ]);
  });

  test("a transaction seen twice is saved once, and says so", async () => {
    await insertUser(handle.db, BUYER);

    await record("buy-with-usdc");
    const before = await handle.db.select().from(positions);

    expect(await record("buy-with-usdc")).toEqual({ ...nothing, usersNotified: 1 });
    expect(await handle.db.$count(trades)).toBe(1);
    expect(await handle.db.$count(transfers)).toBe(1);
    expect(await handle.db.select().from(positions)).toEqual(before);
  });

  test("a swap seen again after its price is gone isn't saved a second time", async () => {
    await insertUser(handle.db, SWAPPER);
    await priceOnTheDay(SWAPPED, "0.000005");
    await record("swap-token-for-token");
    await handle.db.delete(candles);

    expect(await record("swap-token-for-token")).toEqual({ ...nothing, usersNotified: 1 });
    expect(await handle.db.$count(trades)).toBe(2);
    expect(await handle.db.$count(transfers)).toBe(2);
  });

  test("two of our people in one transaction each get their own rows", async () => {
    const sender = await insertUser(handle.db, USDC_SENDER);
    const receiver = await insertUser(handle.db, USDC_RECEIVER);

    expect(await record("transfer-usdc")).toEqual({ ...nothing, transfers: 2, usersNotified: 2 });

    const rows = await handle.db.select().from(transfers);
    expect(rows).toHaveLength(2);
    expect(rows).toContainEqual(
      expect.objectContaining({ userId: sender, direction: "out", kind: "withdrawal" }),
    );
    expect(rows).toContainEqual(
      expect.objectContaining({ userId: receiver, direction: "in", kind: "deposit" }),
    );
    expect((await notificationsSoFar()).sort()).toEqual([sender, receiver].sort());
  });

  test("does nothing for a transaction none of our users took part in", async () => {
    await insertUser(handle.db, SOL_RECEIVER);

    expect(await record("transfer-usdc")).toEqual(nothing);
    expect(await notificationsSoFar()).toEqual([]);
  });

  test("does nothing for a transaction that moved nothing", async () => {
    const normalized = await fixture("version-1");
    expect(await save({ ...normalized, solDeltas: [], tokenDeltas: [] })).toEqual(nothing);
  });

  test("keeps nothing and sends nothing when the transaction rolls back", async () => {
    await insertUser(handle.db, BUYER);
    const normalized = await fixture("buy-with-usdc");

    const rolledBack = handle.db.transaction(async (tx) => {
      await recordTransaction(tx, normalized);
      throw new Error("something after it broke");
    });

    await expect(rolledBack).rejects.toThrow("something after it broke");
    expect(await handle.db.$count(trades)).toBe(0);
    expect(await handle.db.$count(transfers)).toBe(0);
    expect(await handle.db.$count(positions)).toBe(0);
    expect(await notificationsSoFar()).toEqual([]);
  });
});

describe("transactions that arrive in any order", () => {
  const ME = "made-up-me";
  const TOKEN = "made-up-token";

  // One change of a token, and of USDC for a trade. Someone else pays the network fee.
  function change(slot: number, tokenDelta: bigint, usdcDelta = 0n): NormalizedTx {
    const deltas = [
      { mint: TOKEN, deltaRaw: tokenDelta },
      { mint: USDC.mint, deltaRaw: usdcDelta },
    ];
    return {
      signature: `made-up-${slot}`,
      slot: BigInt(slot),
      indexInBlock: 0,
      blockTime: new Date(Date.UTC(2026, 11, 24, 10, slot)),
      failed: false,
      feePayer: "made-up-relayer",
      networkFeeLamports: 5_000n,
      tokenDeltas: deltas
        .filter(({ deltaRaw }) => deltaRaw !== 0n)
        .map((delta) => ({ owner: ME, decimals: 6, ...delta })),
      solDeltas: [],
      rentDeltas: [],
    };
  }

  const buy = change(1, 10_000_000n, -5_000_000n);
  const deposit = change(2, 10_000_000n);
  const sale = change(3, -15_000_000n, 12_000_000n);
  const laterBuy = change(4, 5_000_000n, -9_000_000n);

  async function ledger() {
    const [position] = await handle.db.select().from(positions);
    const sales = await handle.db.select().from(trades).orderBy(asc(trades.slot));
    return {
      ...position,
      updatedAt: null,
      userId: null,
      results: sales.map((row) => row.realizedPnlMicro),
    };
  }

  test("all 24 orders of four transactions give the same position and results", async () => {
    // The deposit counts at $0.70, so 20 tokens cost $12 and the 15 sold cost $9.
    const expected = {
      tokenMint: TOKEN,
      quantityRaw: 10_000_000n,
      costBasisMicro: 12_000_000n,
      realizedPnlMicro: 3_000_000n,
      firstAcquiredAt: buy.blockTime,
      lastTradeAt: laterBuy.blockTime,
      updatedAt: null,
      userId: null,
      results: [null, 3_000_000n, null],
    };
    const all = [buy, deposit, sale, laterBuy];
    const orders = all.flatMap((a) =>
      all.flatMap((b) =>
        all.flatMap((c) =>
          all.flatMap((d) => (new Set([a, b, c, d]).size === 4 ? [[a, b, c, d]] : [])),
        ),
      ),
    );
    expect(orders).toHaveLength(24);
    for (const order of orders) {
      await clearLedger(handle.db);
      await insertUser(handle.db, ME);
      await priceOnTheDay(TOKEN, "0.7");
      for (const normalized of order) await save(normalized);
      expect(await ledger()).toEqual(expected);
    }
  });

  test("a sale before its deposit reports a gap, and the deposit closes it", async () => {
    await insertUser(handle.db, ME);
    await priceOnTheDay(TOKEN, "0.7");

    expect((await save(sale)).gaps).toEqual([TOKEN]);
    // Nothing we saw arrive, so neither a gain nor a loss yet.
    expect((await ledger()).realizedPnlMicro).toBe(0n);

    // Still 5 tokens short, but that's the old gap: this transaction made none.
    expect((await save(deposit)).gaps).toEqual([]);
    expect((await save(buy)).gaps).toEqual([]);
    expect(await ledger()).toMatchObject({
      quantityRaw: 5_000_000n,
      realizedPnlMicro: 3_000_000n,
    });
  });

  test("tokens that came in without a known price are no profit when sold", async () => {
    await insertUser(handle.db, ME);
    await save(deposit);
    await save(change(3, -10_000_000n, 12_000_000n));
    expect(await ledger()).toMatchObject({ quantityRaw: 0n, realizedPnlMicro: 0n, results: [0n] });
  });

  test("money taken back from another app with a small tip is no profit", async () => {
    await insertUser(handle.db, ME);
    await priceOnTheDay(SOL.mint, "190");
    const back = change(5, 0n, 1_000_000_000n);
    await save({
      ...back,
      solDeltas: [{ owner: ME, deltaLamports: -100_000n, exact: true }],
    });

    expect(await handle.db.$count(trades)).toBe(0);
    const rows = await handle.db.select().from(transfers).orderBy(asc(transfers.direction));
    expect(rows).toMatchObject([
      { kind: "deposit", mint: USDC.mint, usdValueMicro: 1_000_000_000n },
      { kind: "other", mint: SOL.mint, usdValueMicro: 19_000n },
    ]);
    expect(await ledger()).toMatchObject({ tokenMint: SOL.mint, realizedPnlMicro: 0n });
  });

  test("two workers at once don't lose each other's rows", async () => {
    await insertUser(handle.db, ME);
    const second = createDb(testDatabaseUrl("indexer"), { maxConnections: 1 });
    const saved = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    try {
      const one = handle.db.transaction(async (tx) => {
        await recordTransaction(tx, buy);
        saved.resolve();
        await finish.promise;
      });
      await saved.promise;
      const two = second.db.transaction((tx) => recordTransaction(tx, laterBuy));
      // Long enough for the second one to reach the first one's lock.
      await Bun.sleep(200);
      finish.resolve();
      await Promise.all([one, two]);
    } finally {
      finish.resolve();
      await second.close();
    }
    expect(await ledger()).toMatchObject({ quantityRaw: 15_000_000n, costBasisMicro: 14_000_000n });
  });
});
