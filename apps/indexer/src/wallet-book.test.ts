import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import {
  type DbHandle,
  type NewWalletCheck,
  swapIntents,
  trades,
  transfers,
  users,
  walletChecks,
  webhookEvents,
} from "@repo/db";
import { createTestDb } from "@repo/db/testing";
import { USDC } from "@repo/solana";
import { eq } from "drizzle-orm";
import { MAX_ATTEMPTS } from "./inbox";
import { clearLedger, insertUser } from "./testing";
import { createWalletBook, type WalletBook } from "./wallet-book";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

let handle: DbHandle;
let book: WalletBook;
let maya: string;

beforeAll(async () => {
  handle = await createTestDb("indexer");
  book = createWalletBook(handle.db);
});

afterAll(async () => {
  await handle.close();
});

beforeEach(async () => {
  await handle.db.delete(webhookEvents);
  await clearLedger(handle.db);
  maya = await insertUser(handle.db, "made-up-wallet");
});

const ago = (ms: number) => new Date(Date.now() - ms);
const due = async (options = {}) =>
  (await book.due({ limit: 10, ...options })).map(({ userId }) => userId);

// Checked an hour ago, and the next time is in an hour, unless the test says otherwise.
async function checked(overrides: Partial<NewWalletCheck> = {}, userId = maya) {
  const values = { userId, checkedAt: ago(HOUR), nextCheckAt: ago(-HOUR), ...overrides };
  await handle.db.insert(walletChecks).values(values);
}

async function confirmedSwap(finishedAt: Date, status: "confirmed" | "failed" = "confirmed") {
  await handle.db.insert(swapIntents).values({
    userId: maya,
    side: "buy",
    inputMint: USDC.mint,
    outputMint: "made-up-token",
    inAmountRaw: 10n,
    expectedOutRaw: 1n,
    minOutRaw: 1n,
    provider: "jupiter",
    messageHash: "0".repeat(64),
    lastValidBlockHeight: 1n,
    signature: "made-up-swap",
    expiresAt: new Date(0),
    status,
    finishedAt,
  });
}

describe("due", () => {
  test("a wallet that was never checked, with what a check needs", async () => {
    const [wallet] = await book.due({ limit: 10 });
    expect(wallet).toEqual({
      userId: maya,
      walletAddress: "made-up-wallet",
      completeToSlot: null,
      differsSince: null,
      asOf: expect.any(Date),
    });
    expect(Math.abs(Date.now() - (wallet?.asOf.getTime() ?? 0))).toBeLessThan(MINUTE);
  });

  test("not one that was checked, until its time comes", async () => {
    await checked();
    expect(await due()).toEqual([]);

    await handle.db.update(walletChecks).set({ nextCheckAt: ago(1_000) });
    expect(await due()).toEqual([maya]);
  });

  test("once more, a minute after Helius started watching", async () => {
    await checked({ checkedAt: ago(2 * MINUTE) });
    const watchedSince = (webhookRegisteredAt: Date) =>
      handle.db.update(users).set({ webhookRegisteredAt });

    await watchedSince(ago(30_000));
    expect(await due()).toEqual([]);

    await watchedSince(ago(90_000));
    expect(await due()).toEqual([maya]);

    await handle.db.update(walletChecks).set({ checkedAt: ago(10_000) });
    expect(await due()).toEqual([]);
  });

  test("when a swap made in the app isn't in the ledger after two minutes", async () => {
    await checked();
    await confirmedSwap(ago(MINUTE));
    expect(await due()).toEqual([]);

    await handle.db.update(swapIntents).set({ finishedAt: ago(3 * MINUTE) });
    expect(await due()).toEqual([maya]);

    // Somebody else's swap is no reason to look at this wallet.
    const other = await insertUser(handle.db, "made-up-other");
    await checked({}, other);
    expect(await due()).toEqual([maya]);

    // One look is enough: after that, the check itself says when to look again.
    await handle.db.update(walletChecks).set({ checkedAt: ago(30_000) });
    expect(await due()).toEqual([]);
  });

  test("not for a swap that failed, is in the ledger, or is older than a day", async () => {
    await checked({ checkedAt: ago(48 * HOUR) });
    await confirmedSwap(ago(3 * MINUTE), "failed");
    expect(await due()).toEqual([]);

    await handle.db.update(swapIntents).set({ status: "confirmed", finishedAt: ago(25 * HOUR) });
    expect(await due()).toEqual([]);

    await handle.db.update(swapIntents).set({ finishedAt: ago(3 * MINUTE) });
    expect(await due()).toEqual([maya]);
    await handle.db.insert(trades).values({
      userId: maya,
      walletAddress: "made-up-wallet",
      signature: "made-up-swap",
      slot: 1n,
      blockTime: new Date(0),
      side: "buy",
      tokenMint: "made-up-token",
      tokenAmountRaw: 1n,
      quoteMint: USDC.mint,
      quoteAmountRaw: 10n,
      usdValueMicro: 10n,
      valuation: "exact",
      source: "app",
    });
    expect(await due()).toEqual([]);
  });

  test("never someone who deleted their account", async () => {
    await handle.db.update(users).set({ status: "deleted" });
    expect(await due()).toEqual([]);
    await handle.db.update(users).set({ status: "banned" });
    expect(await due()).toEqual([maya]);
  });

  test("new wallets first, then the longest wait, up to the limit and without the skipped", async () => {
    const [early, late] = [await insertUser(handle.db, "b"), await insertUser(handle.db, "c")];
    await checked({ nextCheckAt: ago(1_000) }, late);
    await checked({ nextCheckAt: ago(5_000) }, early);
    expect(await due()).toEqual([maya, early, late]);
    expect(await due({ limit: 2 })).toEqual([maya, early]);
    expect(await due({ skip: [maya, early] })).toEqual([late]);
  });
});

describe("unknown", () => {
  const known = (list: string[]) => book.unknown(maya, list);
  const event = (signature: string, more = {}) =>
    handle.db.insert(webhookEvents).values({ provider: "helius", signature, payload: {}, ...more });
  const transfer = (signature: string, userId: string) =>
    handle.db.insert(transfers).values({
      userId,
      walletAddress: "made-up-wallet",
      signature,
      slot: 1n,
      blockTime: new Date(0),
      direction: "in",
      mint: USDC.mint,
      amountRaw: 1n,
      kind: "deposit",
    });

  test("keeps the order, and is fine with nothing", async () => {
    expect(await known(["c", "a", "b"])).toEqual(["c", "a", "b"]);
    expect(await known([])).toEqual([]);
  });

  test("leaves out what this person's ledger has, not what another's has", async () => {
    const other = await insertUser(handle.db, "made-up-other");
    await transfer("mine", maya);
    await transfer("theirs", other);
    await handle.db.insert(trades).values({
      userId: maya,
      walletAddress: "made-up-wallet",
      signature: "my-trade",
      slot: 1n,
      blockTime: new Date(0),
      side: "sell",
      tokenMint: "made-up-token",
      tokenAmountRaw: 1n,
      quoteMint: USDC.mint,
      quoteAmountRaw: 1n,
      usdValueMicro: 1n,
      valuation: "exact",
      source: "external",
    });
    expect(await known(["mine", "theirs", "my-trade"])).toEqual(["theirs"]);
  });

  test("leaves out what we fetched before, whatever came of it", async () => {
    await event("waiting", { provider: "solana" });
    await event("done", { provider: "solana", processedAt: new Date() });
    await event("set-aside", { provider: "solana", attempts: MAX_ATTEMPTS });
    expect(await known(["waiting", "done", "set-aside"])).toEqual([]);
  });

  test("a webhook delivery counts while it waits, not when it left nothing for this person", async () => {
    await event("waiting");
    await event("done", { processedAt: new Date() });
    await event("set-aside", { attempts: MAX_ATTEMPTS });
    expect(await known(["waiting", "done", "set-aside"])).toEqual(["done", "set-aside"]);
  });
});

describe("save", () => {
  test("keeps one row per person, always the newest", async () => {
    const first = {
      checkedAt: new Date(1_000),
      nextCheckAt: new Date(2_000),
      completeToSlot: 5n,
      differsSince: null,
    };
    await book.save(maya, first);
    expect(await handle.db.select().from(walletChecks)).toEqual([{ userId: maya, ...first }]);

    const second = { ...first, checkedAt: new Date(3_000), differsSince: new Date(3_000) };
    await book.save(maya, second);
    const rows = await handle.db.select().from(walletChecks).where(eq(walletChecks.userId, maya));
    expect(rows).toEqual([{ userId: maya, ...second }]);
  });
});
