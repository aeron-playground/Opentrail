import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { type DbHandle, trades, transfers } from "@repo/db";
import { createTestDb } from "@repo/db/testing";
import { SOL, USDC } from "@repo/solana";
import { type NormalizedTx, normalizeRpcTransaction } from "../ingest/normalize-rpc";
import { recordTransaction } from "../ingest/record";
import { clearLedger, insertUser, loadFixture } from "../testing";
import { ledgerHoldings } from "./holdings";

const FAR_AWAY = 10n ** 12n;

let handle: DbHandle;

beforeAll(async () => {
  handle = await createTestDb("indexer");
});

afterAll(async () => {
  await handle.close();
});

beforeEach(async () => {
  await clearLedger(handle.db);
});

const holdings = async (userId: string, slot = FAR_AWAY) =>
  Object.fromEntries(await ledgerHoldings(handle.db, userId, slot));

// What the balances on the chain say changed for one wallet, per mint.
function chainChanges({ tokenDeltas, solDeltas }: NormalizedTx, wallet: string) {
  const changes: Record<string, bigint> = {};
  const add = (mint: string, amount: bigint) => {
    changes[mint] = (changes[mint] ?? 0n) + amount;
  };
  for (const delta of tokenDeltas) if (delta.owner === wallet) add(delta.mint, delta.deltaRaw);
  for (const delta of solDeltas) if (delta.owner === wallet) add(SOL.mint, delta.deltaLamports);
  return Object.fromEntries(Object.entries(changes).filter(([, amount]) => amount !== 0n));
}

describe("ledgerHoldings", () => {
  test.each([
    "buy-with-usdc",
    "sell-for-usdc",
    "buy-opens-account",
    "sell-closes-account",
    "swap-token-for-token",
    "deposit-pays-rent",
    "transfer-sol",
    "transfer-usdc",
    "external-swap-usdc",
    "failed",
  ])("adds up to what the chain says: %s", async (name) => {
    const normalized = normalizeRpcTransaction(await loadFixture(name));
    const wallets = new Set(
      [...normalized.tokenDeltas, ...normalized.solDeltas].map(({ owner }) => owner),
    );
    const people = new Map<string, string>();
    for (const wallet of wallets) people.set(wallet, await insertUser(handle.db, wallet));
    await handle.db.transaction((tx) => recordTransaction(tx, normalized));

    // Every account in it, as if each were one of our people.
    for (const [wallet, userId] of people) {
      expect(await holdings(userId)).toEqual(chainChanges(normalized, wallet));
    }
  });

  const row = (userId: string, signature: string, slot: bigint) => ({
    userId,
    walletAddress: "made-up-wallet",
    signature,
    slot,
    blockTime: new Date(0),
  });

  test("counts rows up to the slot, and only this person's", async () => {
    const maya = await insertUser(handle.db, "made-up-wallet");
    const other = await insertUser(handle.db, "made-up-other");
    const deposit = { direction: "in", kind: "deposit", mint: USDC.mint } as const;
    await handle.db.insert(transfers).values([
      { ...row(maya, "a", 10n), ...deposit, amountRaw: 1n },
      { ...row(maya, "b", 11n), ...deposit, amountRaw: 20n },
      { ...row(maya, "c", 12n), ...deposit, amountRaw: 300n },
      { ...row(other, "d", 10n), ...deposit, amountRaw: 4_000n },
    ]);
    expect(await holdings(maya, 11n)).toEqual({ [USDC.mint]: 21n });
    expect(await holdings(maya, 9n)).toEqual({});
  });

  test("every digit counts, less than nothing shows a hole, and zero isn't listed", async () => {
    const maya = await insertUser(handle.db, "made-up-wallet");
    const huge = 10n ** 40n - 1n;
    const deposit = { direction: "in", kind: "deposit" } as const;
    const withdrawal = { direction: "out", kind: "withdrawal" } as const;
    await handle.db.insert(transfers).values([
      { ...row(maya, "a", 1n), ...deposit, mint: "made-up-huge", amountRaw: huge },
      { ...row(maya, "b", 1n), ...withdrawal, mint: "made-up-hole", amountRaw: 7n },
      { ...row(maya, "c", 1n), ...deposit, mint: "made-up-gone", amountRaw: 5n },
      { ...row(maya, "d", 2n), ...withdrawal, mint: "made-up-gone", amountRaw: 5n },
    ]);
    expect(await holdings(maya)).toEqual({ "made-up-huge": huge, "made-up-hole": -7n });
  });

  test("a trade for USDC moves the USDC too, on both sides", async () => {
    const maya = await insertUser(handle.db, "made-up-wallet");
    const trade = {
      tokenMint: "made-up-token",
      quoteMint: USDC.mint,
      usdValueMicro: 1n,
      valuation: "exact",
      source: "external",
    } as const;
    await handle.db.insert(trades).values([
      { ...row(maya, "a", 1n), ...trade, side: "buy", tokenAmountRaw: 50n, quoteAmountRaw: 100n },
      { ...row(maya, "b", 2n), ...trade, side: "sell", tokenAmountRaw: 20n, quoteAmountRaw: 70n },
    ]);
    expect(await holdings(maya)).toEqual({ "made-up-token": 30n, [USDC.mint]: -30n });
  });

  test("a swap between two other tokens counts each once", async () => {
    const maya = await insertUser(handle.db, "made-up-wallet");
    const both = {
      ...row(maya, "a", 1n),
      usdValueMicro: 1n,
      valuation: "estimated",
      source: "external",
    } as const;
    await handle.db.insert(trades).values([
      {
        ...both,
        side: "sell",
        tokenMint: SOL.mint,
        tokenAmountRaw: 3n,
        quoteMint: "made-up-token",
        quoteAmountRaw: 8n,
      },
      {
        ...both,
        side: "buy",
        tokenMint: "made-up-token",
        tokenAmountRaw: 8n,
        quoteMint: SOL.mint,
        quoteAmountRaw: 3n,
      },
    ]);
    expect(await holdings(maya)).toEqual({ [SOL.mint]: -3n, "made-up-token": 8n });
  });
});
