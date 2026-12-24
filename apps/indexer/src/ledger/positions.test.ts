import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import {
  type DbHandle,
  type NewTrade,
  type NewTransfer,
  positions,
  trades,
  transfers,
} from "@repo/db";
import { createTestDb } from "@repo/db/testing";
import { eq } from "drizzle-orm";
import { clearLedger, insertUser } from "../testing";
import { rebuildPosition } from "./positions";

const MINT = "made-up-mint";
const at = (minute: number) => new Date(Date.UTC(2026, 11, 24, 10, minute));

let handle: DbHandle;
let userId: string;

beforeAll(async () => {
  handle = await createTestDb("indexer");
});

afterAll(async () => {
  await handle.close();
});

beforeEach(async () => {
  await clearLedger(handle.db);
  userId = await insertUser(handle.db, "made-up-wallet");
});

// Rows at minute `slot`, so slots and times go together.
async function trade(slot: number, side: "buy" | "sell", amount: bigint, value: bigint, more = {}) {
  const row: NewTrade = {
    userId,
    walletAddress: "made-up-wallet",
    signature: `trade-${slot}`,
    slot: BigInt(slot),
    blockTime: at(slot),
    side,
    tokenMint: MINT,
    tokenAmountRaw: amount,
    quoteMint: "made-up-usdc",
    quoteAmountRaw: 1n,
    usdValueMicro: value,
    valuation: "exact",
    source: "external",
    ...more,
  };
  await handle.db.insert(trades).values(row);
}

async function moved(
  slot: number,
  direction: "in" | "out",
  amount: bigint,
  value: bigint | null,
  mint = MINT,
) {
  const row: NewTransfer = {
    userId,
    walletAddress: "made-up-wallet",
    signature: `transfer-${slot}`,
    slot: BigInt(slot),
    blockTime: at(slot),
    direction,
    mint,
    amountRaw: amount,
    kind: direction === "in" ? "deposit" : "withdrawal",
    usdValueMicro: value,
  };
  await handle.db.insert(transfers).values(row);
}

const rebuild = (mint = MINT) => handle.db.transaction((tx) => rebuildPosition(tx, userId, mint));
const saved = async () => (await handle.db.select().from(positions))[0];
const resultOf = async (signature: string) =>
  (await handle.db.select().from(trades).where(eq(trades.signature, signature)))[0]
    ?.realizedPnlMicro;

describe("rebuildPosition", () => {
  test("the worked example of the help page, from trades and a transfer", async () => {
    await trade(1, "buy", 10_000_000n, 5_000_000n);
    await moved(2, "in", 10_000_000n, 7_000_000n);
    await trade(3, "sell", 5_000_000n, 4_000_000n);

    expect(await rebuild()).toEqual({ changed: true, gaps: [] });

    expect(await saved()).toEqual({
      userId,
      tokenMint: MINT,
      quantityRaw: 15_000_000n,
      costBasisMicro: 9_000_000n,
      realizedPnlMicro: 1_000_000n,
      firstAcquiredAt: at(1),
      lastTradeAt: at(3),
      updatedAt: expect.any(Date),
    });
    expect(await resultOf("trade-3")).toBe(1_000_000n);
    expect(await resultOf("trade-1")).toBeNull();
  });

  test("each sale keeps its own result, not the running total", async () => {
    await trade(1, "buy", 10n, 100n);
    await trade(2, "sell", 5n, 80n);
    await trade(3, "sell", 5n, 40n);
    await rebuild();
    expect(await resultOf("trade-2")).toBe(30n);
    expect(await resultOf("trade-3")).toBe(-10n);
    expect((await saved())?.realizedPnlMicro).toBe(20n);
  });

  test("changes nothing when nothing changed, not even the time", async () => {
    await trade(1, "buy", 10n, 100n);
    await trade(2, "sell", 5n, 80n);
    await rebuild();
    const before = await saved();

    expect(await rebuild()).toEqual({ changed: false, gaps: [] });
    expect(await saved()).toEqual(before);
  });

  test.each([
    ["quantityRaw", { quantityRaw: 1n }],
    ["costBasisMicro", { costBasisMicro: 1n }],
    ["realizedPnlMicro", { realizedPnlMicro: 1n }],
    ["firstAcquiredAt", { firstAcquiredAt: at(59) }],
    ["lastTradeAt", { lastTradeAt: null }],
  ])("repairs a wrong %s", async (_, wrong) => {
    await trade(1, "buy", 10n, 100n);
    await rebuild();
    const right = await saved();
    await handle.db.update(positions).set(wrong);

    expect((await rebuild()).changed).toBe(true);
    expect(await saved()).toEqual({ ...right, updatedAt: expect.any(Date) } as typeof right);
  });

  test("repairs a wrong result of one sale, also when the position is right", async () => {
    await trade(1, "buy", 10n, 100n);
    await trade(2, "sell", 5n, 80n);
    await rebuild();
    await handle.db.update(trades).set({ realizedPnlMicro: 1n }).where(eq(trades.side, "sell"));

    expect((await rebuild()).changed).toBe(true);
    expect(await resultOf("trade-2")).toBe(30n);
  });

  test("a transfer without a known value adds no cost, and no profit when it's sold", async () => {
    await moved(1, "in", 10n, null);
    await rebuild();
    expect(await saved()).toMatchObject({
      quantityRaw: 10n,
      costBasisMicro: 0n,
      lastTradeAt: null,
    });

    await trade(2, "sell", 10n, 500n);
    await rebuild();
    expect(await saved()).toMatchObject({ quantityRaw: 0n, realizedPnlMicro: 0n });
  });

  test("selling everything and buying again starts the holding time again", async () => {
    await trade(1, "buy", 10n, 100n);
    await moved(2, "out", 10n, null);
    await rebuild();
    expect((await saved())?.firstAcquiredAt).toEqual(at(1));

    await trade(3, "buy", 4n, 50n);
    await trade(4, "buy", 4n, 50n);
    await rebuild();
    expect(await saved()).toMatchObject({ quantityRaw: 8n, costBasisMicro: 100n });
    expect((await saved())?.firstAcquiredAt).toEqual(at(3));
  });

  test("names the transactions that spent tokens we never saw arrive", async () => {
    await trade(1, "buy", 10n, 100n);
    await trade(2, "sell", 15n, 300n);
    await moved(3, "out", 1n, null);
    expect((await rebuild()).gaps).toEqual(["trade-2", "transfer-3"]);
  });

  test("uses the place in the block for two trades in one block", async () => {
    await trade(1, "buy", 10n, 100n);
    // Same slot: the sale came first, so it only sold cheap tokens.
    await trade(2, "buy", 10n, 900n, { signature: "a", indexInBlock: 8 });
    await trade(2, "sell", 10n, 100n, { signature: "b", indexInBlock: 3 });
    await rebuild();
    expect(await resultOf("b")).toBe(0n);
  });

  test("only counts rows of this person and this token", async () => {
    await trade(1, "buy", 10n, 100n);
    await trade(2, "buy", 10n, 100n, { tokenMint: "another-mint" });
    await moved(2, "in", 10n, 100n, "another-mint");
    const mine = userId;
    userId = await insertUser(handle.db, "another-wallet");
    await trade(3, "buy", 10n, 100n);
    await moved(4, "in", 10n, 100n);
    userId = mine;
    await rebuild();
    expect(await handle.db.select().from(positions)).toMatchObject([
      { userId: mine, tokenMint: MINT, quantityRaw: 10n },
    ]);
  });

  test("a position without any rows behind it goes away, and only that one", async () => {
    await trade(1, "buy", 10n, 100n);
    await rebuild();
    await handle.db.delete(trades);
    const values = { quantityRaw: 1n, costBasisMicro: 0n, realizedPnlMicro: 0n };
    const other = { ...values, firstAcquiredAt: at(1), tokenMint: "another-mint" };
    const someone = await insertUser(handle.db, "another-wallet");
    await handle.db.insert(positions).values([
      { ...other, userId },
      { ...other, userId: someone, tokenMint: MINT },
    ]);

    expect(await rebuild()).toEqual({ changed: true, gaps: [] });
    expect(await rebuild()).toEqual({ changed: false, gaps: [] });
    const left = await handle.db.select().from(positions);
    expect(left).toHaveLength(2);
    expect(left).not.toContainEqual(expect.objectContaining({ userId, tokenMint: MINT }));
  });
});
