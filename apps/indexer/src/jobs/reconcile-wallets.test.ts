import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import {
  BALANCE_CHANGED_CHANNEL,
  type DbHandle,
  positions,
  transfers,
  type WalletCheck,
  walletChecks,
  webhookEvents,
} from "@repo/db";
import { createTestDb } from "@repo/db/testing";
import { associatedTokenAddress, SOL, USDC } from "@repo/solana";
import { sql } from "drizzle-orm";
import { createInbox, type Inbox } from "../inbox";
import { normalizeRpcTransaction } from "../ingest/normalize-rpc";
import { createFakeSolanaWallets, type FakeSolanaWallets } from "../providers/solana/fake";
import { HISTORY_PAGE } from "../providers/solana/wallets";
import { capturedLogger, clearLedger, fakeSignature, insertUser, loadFixture } from "../testing";
import { createWalletBook, type WalletBook } from "../wallet-book";
import { processInboxJob } from "./process-inbox";
import {
  MAX_FETCHED,
  MAX_HISTORY_CALLS,
  MAX_HISTORY_PAGES,
  reconcileWalletsJob,
  WALLETS_PER_RUN,
} from "./reconcile-wallets";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
// Real mainnet accounts from the fixtures (public data). The people owning them are made up.
const ME = "7uTT8Xi5RWXzy7h9XL244GRgEycDYDhLjr3ZyNdXi8pZ";
const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";

type Raw = Record<string, unknown>;

let handle: DbHandle;
let inbox: Inbox;
let book: WalletBook;
let solana: FakeSolanaWallets;
let log: ReturnType<typeof capturedLogger>;

beforeAll(async () => {
  handle = await createTestDb("indexer");
  inbox = createInbox(handle.db);
  book = createWalletBook(handle.db);
});

afterAll(async () => {
  await handle.close();
});

let job: ReturnType<typeof reconcileWalletsJob>;

beforeEach(async () => {
  await handle.db.delete(webhookEvents);
  await clearLedger(handle.db);
  solana = createFakeSolanaWallets();
  log = capturedLogger();
  job = reconcileWalletsJob({ walletBook: book, inbox, solana, logger: log.logger });
});

const process = () => processInboxJob({ inbox, logger: log.logger }).run();
const signatureOf = (raw: Raw) => normalizeRpcTransaction(raw).signature;
const messages = () => log.lines.map(({ msg }) => msg);

async function savedCheck(): Promise<WalletCheck> {
  const [row] = await handle.db.select().from(walletChecks);
  if (!row) throw new Error("the wallet wasn't checked");
  return row;
}

const untilNext = ({ checkedAt, nextCheckAt }: WalletCheck) =>
  nextCheckAt.getTime() - checkedAt.getTime();

// As if this much time had passed since the last check.
const pass = (ms: number) =>
  handle.db.execute(sql`update ${walletChecks} set
    checked_at = checked_at - ${ms} * interval '1 millisecond',
    next_check_at = next_check_at - ${ms} * interval '1 millisecond',
    differs_since = differs_since - ${ms} * interval '1 millisecond'`);

// A deposit in the RPC's shape, that only names `named` among its accounts.
function deposit(amount: number, slot: number, { mint = USDC.mint, owner = ME, named = ME } = {}) {
  const balance = (value: number) => ({
    accountIndex: 1,
    mint,
    owner,
    uiTokenAmount: { amount: String(value), decimals: 6 },
  });
  return {
    slot,
    transactionIndex: 0,
    blockTime: 1_766_000_000 + slot,
    meta: {
      err: null,
      fee: 5_000,
      preBalances: [10_000, 0],
      postBalances: [5_000, 0],
      preTokenBalances: [balance(0)],
      postTokenBalances: [balance(amount)],
    },
    transaction: {
      signatures: [fakeSignature()],
      message: { accountKeys: ["made-up-sender", named] },
    },
  };
}

// What the chain says after these transactions: the holdings, and the history of each address.
function onChain(
  history: Record<string, Raw[]>,
  { slot = 1_000, accounts = [] as { address: string; mint: string }[], wallet = ME } = {},
) {
  const amounts = new Map<string, bigint>();
  const all = new Map(
    Object.values(history)
      .flat()
      .map((raw) => [signatureOf(raw), raw]),
  );
  for (const raw of all.values()) {
    const { tokenDeltas, solDeltas } = normalizeRpcTransaction(raw);
    for (const { owner, mint, deltaRaw } of tokenDeltas) {
      if (owner === wallet) amounts.set(mint, (amounts.get(mint) ?? 0n) + deltaRaw);
    }
    for (const { owner, deltaLamports } of solDeltas) {
      if (owner === wallet) amounts.set(SOL.mint, (amounts.get(SOL.mint) ?? 0n) + deltaLamports);
    }
  }
  solana.holdings.set(wallet, { slot: BigInt(slot), amounts, accounts });
  for (const [signature, raw] of all) solana.transactions.set(signature, raw);
  for (const [address, list] of Object.entries(history)) {
    const entries = list.map((raw) => ({
      signature: signatureOf(raw),
      slot: normalizeRpcTransaction(raw).slot,
    }));
    solana.history.set(address, entries.reverse());
  }
}

const deliver = (...list: Raw[]) =>
  inbox.save(
    "helius",
    list.map((payload) => ({ signature: signatureOf(payload), payload })),
  );

describe("a wallet where nothing is missing", () => {
  test("takes one look at what it holds, and waits a day", async () => {
    await insertUser(handle.db, ME);
    const real = await loadFixture("transfer-usdc");
    const { slot } = normalizeRpcTransaction(real);
    onChain({ [ME]: [real] }, { slot: Number(slot) });
    await deliver(real);
    await process();

    await job.run();

    expect(solana.calls).toEqual([`getHoldings ${ME}`]);
    const check = await savedCheck();
    expect(check).toMatchObject({ completeToSlot: slot, differsSince: null });
    expect(untilNext(check)).toBe(DAY);
    expect(messages()).toEqual(["ledger updated"]);

    await job.run();
    expect(solana.calls).toHaveLength(1);
  });

  test("an empty new wallet is right too", async () => {
    await insertUser(handle.db, ME);
    await job.run();
    expect(solana.calls).toHaveLength(1);
    expect(await savedCheck()).toMatchObject({ completeToSlot: 0n, differsSince: null });
  });
});

describe("a lost transaction", () => {
  test("is fetched into the inbox, and the next check is right", async () => {
    const maya = await insertUser(handle.db, ME);
    const [here, lost] = [deposit(5, 10), deposit(70, 20)];
    onChain({ [ME]: [here, lost] });
    await deliver(here);
    await process();

    await job.run();

    const check = await savedCheck();
    expect(check.completeToSlot).toBeNull();
    expect(check.differsSince).toEqual(check.checkedAt);
    expect(untilNext(check)).toBe(5 * MINUTE);
    expect(solana.calls).toContain(`getTransaction ${signatureOf(lost)}`);
    expect(solana.calls).not.toContain(`getTransaction ${signatureOf(here)}`);
    expect(log.lines).toContainEqual(
      expect.objectContaining({ msg: "missing transactions found", userId: maya, found: 1 }),
    );

    await process();
    await pass(5 * MINUTE);
    await job.run();

    expect(await book.holdings(maya, 1_000n)).toEqual(new Map([[USDC.mint, 75n]]));
    expect(await savedCheck()).toMatchObject({ completeToSlot: 1_000n, differsSince: null });
    expect(messages()).not.toContain("the ledger differs from the chain");
  });

  test("tells the app about it, like any other transaction", async () => {
    const maya = await insertUser(handle.db, ME);
    onChain({ [ME]: [deposit(70, 20)] });
    const told: string[] = [];
    const stop = await handle.listen(BALANCE_CHANGED_CHANNEL, (id) => told.push(id));
    await job.run();
    await process();
    await Bun.sleep(50);
    await stop();
    expect(told).toEqual([maya]);
  });

  test("a deposit that never names the wallet is found through the token account", async () => {
    await insertUser(handle.db, ME);
    const quiet = deposit(70, 20, { named: "my-usdc-account" });
    onChain(
      { [ME]: [], "my-usdc-account": [quiet] },
      {
        accounts: [
          { address: "my-usdc-account", mint: USDC.mint },
          { address: "my-other-account", mint: JUP },
        ],
      },
    );

    await job.run();

    expect(await handle.db.$count(webhookEvents)).toBe(1);
    // The other token is right, so nobody asks about its account.
    expect(solana.calls).not.toContain("getHistory my-other-account");
  });

  test("the real one: a fee in USDC, whose receiver isn't named at all", async () => {
    const wallet = "8Xn4YW9vTrW3MXkLdT2vbxd3ykcpMQK5iy9RuD146H6y";
    const address = "7L4NtBrLDAjmpJVuqqBcu2Njk6xrfhmvQWaFox5Vjqq";
    const maya = await insertUser(handle.db, wallet);
    const real = await loadFixture("buy-opens-account");
    onChain({ [address]: [real] }, { wallet, accounts: [{ address, mint: USDC.mint }] });
    await job.run();
    await process();
    expect(await book.holdings(maya, 10n ** 12n)).toEqual(new Map([[USDC.mint, 250_000n]]));
  });

  test.each(["spl-token", "token-2022"] as const)(
    "is found when the %s account was closed since",
    async (tokenProgram) => {
      await insertUser(handle.db, ME);
      const closed = await associatedTokenAddress({ owner: ME, mint: JUP, tokenProgram });
      const quiet = deposit(70, 20, { mint: JUP, named: closed });
      onChain({ [ME]: [], [closed]: [quiet] });
      await job.run();
      expect(solana.calls).toContain(`getTransaction ${signatureOf(quiet)}`);
    },
  );

  test("the search ends where the ledger was last right", async () => {
    const maya = await insertUser(handle.db, ME);
    const old = deposit(5, 100);
    const [atTheEdge, lost] = [deposit(30, 500), deposit(70, 501)];
    onChain({ [ME]: [old, atTheEdge, lost] });
    await book.save(maya, {
      checkedAt: new Date(0),
      nextCheckAt: new Date(0),
      completeToSlot: 500n,
      differsSince: null,
    });

    await job.run();

    expect(solana.calls.filter((call) => call.startsWith("getTransaction"))).toEqual([
      `getTransaction ${signatureOf(lost)}`,
    ]);
    expect((await savedCheck()).completeToSlot).toBe(500n);
  });

  test("a full page that reaches back far enough is the last one", async () => {
    const maya = await insertUser(handle.db, ME);
    onChain({ [ME]: [deposit(1, 501)] });
    const older = Array.from({ length: 2 * HISTORY_PAGE }, (_, i) => ({
      signature: `older-${i}`,
      slot: 400n,
    }));
    solana.history.set(ME, [...(solana.history.get(ME) ?? []), ...older]);
    await book.save(maya, {
      checkedAt: new Date(0),
      nextCheckAt: new Date(0),
      completeToSlot: 500n,
      differsSince: null,
    });
    await job.run();
    expect(solana.calls.filter((call) => call === `getHistory ${ME}`)).toHaveLength(1);
  });

  test("are saved oldest first over all accounts, each once, and marked as fetched by us", async () => {
    await insertUser(handle.db, ME);
    // Two in one slot: the later one is listed first, like everything newer.
    const [a, b, c, d] = [deposit(1, 10), deposit(2, 20), deposit(3, 30), deposit(4, 30)];
    onChain(
      { [ME]: [a, c, d], "my-usdc-account": [b, c] },
      { accounts: [{ address: "my-usdc-account", mint: USDC.mint }] },
    );
    await job.run();
    const inOrder = [a, b, c, d].map(signatureOf);
    expect((await inbox.nextPending(10)).map(({ signature }) => signature)).toEqual(inOrder);
    expect(solana.calls.filter((call) => call.startsWith("getTransaction"))).toEqual(
      inOrder.map((signature) => `getTransaction ${signature}`),
    );
    const events = await handle.db.select().from(webhookEvents);
    expect(new Set(events.map(({ provider }) => provider))).toEqual(new Set(["solana"]));
  });

  test("is found when everything of a token left the wallet", async () => {
    const maya = await insertUser(handle.db, ME);
    const here = deposit(5, 10);
    onChain({ [ME]: [here] });
    await deliver(here);
    await process();
    // The chain says there's nothing left, so it doesn't list the token at all.
    solana.holdings.set(ME, { slot: 1_000n });
    await job.run();
    expect((await savedCheck()).differsSince).toBeInstanceOf(Date);
    expect(await book.holdings(maya, 1_000n)).toEqual(new Map([[USDC.mint, 5n]]));
  });

  test("long histories are read page by page, and many transactions in several runs", async () => {
    await insertUser(handle.db, ME);
    const lost = Array.from({ length: MAX_FETCHED + 1 }, (_, i) => deposit(1, 10 + i));
    onChain({ [ME]: lost });
    // Newer transactions that somebody else failed: nothing in them is ours.
    const noise = Array.from({ length: HISTORY_PAGE }, (_, i) => ({
      signature: `noise-${i}`,
      slot: 900n,
    }));
    solana.history.set(ME, [...noise, ...(solana.history.get(ME) ?? [])]);

    await job.run();
    expect(solana.calls.filter((call) => call === `getHistory ${ME}`)).toHaveLength(2);
    expect(await handle.db.$count(webhookEvents)).toBe(MAX_FETCHED);
    // There's more to fetch, so it doesn't wait.
    expect(untilNext(await savedCheck())).toBe(0);

    await job.run();
    expect(await handle.db.$count(webhookEvents)).toBe(MAX_FETCHED + 1);
  });

  test("a wallet flooded with transactions can't use up all calls", async () => {
    await insertUser(handle.db, ME);
    onChain({ [ME]: [deposit(1, 10)] });
    const flood = Array.from({ length: (MAX_HISTORY_PAGES + 1) * HISTORY_PAGE }, (_, i) => ({
      signature: `flood-${i}`,
      slot: 900n,
    }));
    solana.history.set(ME, flood);
    await job.run();
    expect(solana.calls.filter((call) => call === `getHistory ${ME}`)).toHaveLength(
      MAX_HISTORY_PAGES,
    );
    expect(solana.calls.filter((call) => call.startsWith("getTransaction"))).toHaveLength(
      MAX_FETCHED,
    );
  });
});

describe("a search that can't finish in one check", () => {
  const historyCalls = () => solana.calls.filter((call) => call.startsWith("getHistory"));

  test("a wallet with very many tokens is searched part by part, each address once", async () => {
    await insertUser(handle.db, ME);
    const mints = Array.from({ length: MAX_HISTORY_CALLS + 10 }, (_, i) => `made-up-${i}`);
    const accounts = mints.map((mint) => ({ address: `account-of-${mint}`, mint }));
    const last = accounts.at(-1)?.address ?? "";
    const quiet = deposit(70, 20, { named: last });
    onChain({ [last]: [quiet] }, { accounts });
    const amounts = new Map(mints.map((mint) => [mint, 1n]));
    solana.holdings.set(ME, { slot: 1_000n, amounts, accounts });

    await job.run();
    expect(historyCalls()).toHaveLength(MAX_HISTORY_CALLS);
    expect(await handle.db.$count(webhookEvents)).toBe(0);
    const check = await savedCheck();
    expect(untilNext(check)).toBe(0);
    expect(check.differsSince).toEqual(check.checkedAt);

    await job.run();
    expect(await handle.db.$count(webhookEvents)).toBe(1);
    expect(historyCalls()).toHaveLength(mints.length + 1);
    expect(new Set(historyCalls()).size).toBe(mints.length + 1);
    expect(untilNext(await savedCheck())).toBe(5 * MINUTE);
    // What was found counts for the whole search, not only for its last part.
    expect(log.lines).toEqual([
      expect.objectContaining({ msg: "missing transactions found", found: 1 }),
    ]);
  });

  test("answers that stay empty don't hide what's newer", async () => {
    await insertUser(handle.db, ME);
    const lost = deposit(70, 900);
    onChain({ [ME]: [lost] });
    const pruned = Array.from({ length: MAX_FETCHED }, (_, i) => ({
      signature: `pruned-${i}`,
      slot: 10n,
    }));
    solana.history.set(ME, [...(solana.history.get(ME) ?? []), ...pruned]);

    await job.run();
    expect(await handle.db.$count(webhookEvents)).toBe(0);
    await job.run();
    expect(await handle.db.$count(webhookEvents)).toBe(1);
  });

  test("a transaction that keeps failing doesn't stop the ones after it", async () => {
    const maya = await insertUser(handle.db, ME);
    const [odd, fine] = [deposit(1, 10), deposit(2, 20)];
    onChain({ [ME]: [odd, fine] });
    solana.failWhen((call) => call === `getTransaction ${signatureOf(odd)}`);

    await job.run();
    expect((await inbox.nextPending(10)).map(({ signature }) => signature)).toEqual([
      signatureOf(fine),
    ]);
    expect(log.lines).toContainEqual(
      expect.objectContaining({
        level: "warn",
        msg: "a missing transaction couldn't be fetched; it will be tried again",
        userId: maya,
        signature: signatureOf(odd),
      }),
    );
    expect(untilNext(await savedCheck())).toBe(5 * MINUTE);

    solana.failWhen(null);
    await pass(5 * MINUTE);
    await job.run();
    expect(await handle.db.$count(webhookEvents)).toBe(2);
  });

  test("if only failures are left, it isn't called a difference nobody can explain", async () => {
    await insertUser(handle.db, ME);
    const odd = deposit(1, 10);
    onChain({ [ME]: [odd] });
    solana.failWhen((call) => call.startsWith("getTransaction"));
    await job.run();
    expect(await handle.db.$count(walletChecks)).toBe(0);
    expect(messages()).toEqual([
      "a missing transaction couldn't be fetched; it will be tried again",
      "a wallet couldn't be checked; it will be tried again",
    ]);
  });

  test("three failed transactions in a row end the check, and the next one goes on after them", async () => {
    await insertUser(handle.db, ME);
    const lost = Array.from({ length: 5 }, (_, i) => deposit(1, 10 + i));
    onChain({ [ME]: lost });
    let time = 0;
    const patient = reconcileWalletsJob({
      walletBook: book,
      inbox,
      solana,
      logger: log.logger,
      now: () => time,
    });
    const bad = new Set(lost.slice(0, 3).map((raw) => `getTransaction ${signatureOf(raw)}`));
    solana.failWhen((call) => bad.has(call));
    await patient.run();
    expect(solana.calls.filter((call) => call.startsWith("getTransaction"))).toHaveLength(3);
    expect(await handle.db.$count(webhookEvents)).toBe(0);

    time = 10 * MINUTE;
    await patient.run();
    expect(await handle.db.$count(webhookEvents)).toBe(2);
  });
});

describe("a hole from before the ledger was last right", () => {
  test("is searched for from the beginning, before anything is called a difference", async () => {
    // Two lost transactions can cancel out, so the wallet once looked right with both missing.
    const maya = await insertUser(handle.db, ME);
    const lost = deposit(70, 20);
    onChain({ [ME]: [lost] });
    await book.save(maya, {
      checkedAt: new Date(0),
      nextCheckAt: new Date(0),
      completeToSlot: 500n,
      differsSince: new Date(0),
    });

    await job.run();
    expect(await handle.db.$count(webhookEvents)).toBe(0);
    const check = await savedCheck();
    expect(check.completeToSlot).toBeNull();
    expect(untilNext(check)).toBe(5 * MINUTE);
    expect(log.lines).toEqual([]);

    await pass(5 * MINUTE);
    await job.run();
    expect((await inbox.nextPending(10)).map(({ signature }) => signature)).toEqual([
      signatureOf(lost),
    ]);
  });
});

describe("a difference that nothing explains", () => {
  test("a message still on its way gets five minutes, and no second copy", async () => {
    await insertUser(handle.db, ME);
    const late = deposit(70, 20);
    onChain({ [ME]: [late] });
    await deliver(late);

    await job.run();
    expect(solana.calls).not.toContain(`getTransaction ${signatureOf(late)}`);
    expect(untilNext(await savedCheck())).toBe(5 * MINUTE);
    expect(log.lines).toEqual([]);

    await process();
    await pass(5 * MINUTE);
    await job.run();
    expect(await savedCheck()).toMatchObject({ completeToSlot: 1_000n, differsSince: null });
    expect(await handle.db.$count(transfers)).toBe(1);
    expect(messages()).toEqual(["ledger updated"]);
  });

  test("after that it warns once a day, without the wallet or amounts, and invents nothing", async () => {
    const maya = await insertUser(handle.db, ME);
    solana.holdings.set(ME, { slot: 1_000n, amounts: new Map([[JUP, 987_654_321n]]) });

    await job.run();
    const { differsSince } = await savedCheck();
    expect(log.lines).toEqual([]);
    await pass(5 * MINUTE);
    await job.run();

    expect(log.lines).toEqual([
      expect.objectContaining({
        level: "warn",
        msg: "the ledger differs from the chain",
        userId: maya,
        mints: [JUP],
      }),
    ]);
    const written = JSON.stringify(log.lines);
    expect(written).not.toContain(ME);
    expect(written).not.toContain("987654321");
    const check = await savedCheck();
    expect(untilNext(check)).toBe(DAY);
    // Still the time it went wrong, not the time of this check.
    expect(check.differsSince?.getTime()).toBe((differsSince?.getTime() ?? 0) - 5 * MINUTE);
    expect(await handle.db.$count(transfers)).toBe(0);
    expect(await handle.db.$count(positions)).toBe(0);
  });

  test("a transaction the server doesn't have isn't asked for all day long", async () => {
    await insertUser(handle.db, ME);
    const gone = deposit(70, 20);
    onChain({ [ME]: [gone] });
    solana.transactions.clear();
    await job.run();
    expect(untilNext(await savedCheck())).toBe(5 * MINUTE);
    await pass(5 * MINUTE);
    await job.run();
    expect(untilNext(await savedCheck())).toBe(DAY);
  });
});

describe("when something fails", () => {
  test("nothing is marked as checked, and the wallet gets a break", async () => {
    const maya = await insertUser(handle.db, ME);
    onChain({ [ME]: [deposit(1, 10), deposit(2, 20)] });
    solana.failWhen((call) => call.startsWith("getHistory"));

    await job.run();
    expect(await handle.db.$count(walletChecks)).toBe(0);
    expect(log.lines).toEqual([
      expect.objectContaining({
        level: "warn",
        msg: "a wallet couldn't be checked; it will be tried again",
        userId: maya,
      }),
    ]);
    expect(JSON.stringify(log.lines)).not.toContain(ME);

    solana.failWhen(null);
    await job.run();
    expect(await handle.db.$count(walletChecks)).toBe(0);
  });

  test("the break ends after ten minutes", async () => {
    await insertUser(handle.db, ME);
    let time = 0;
    const patient = reconcileWalletsJob({
      walletBook: book,
      inbox,
      solana,
      logger: log.logger,
      now: () => time,
    });
    solana.failWhen(() => true);
    await patient.run();
    solana.failWhen(null);

    time = 10 * MINUTE - 1;
    await patient.run();
    expect(solana.calls).toHaveLength(1);
    time = 10 * MINUTE;
    await patient.run();
    expect(await savedCheck()).toMatchObject({ completeToSlot: 0n });
  });

  test("what was fetched before the failure isn't lost or fetched twice", async () => {
    await insertUser(handle.db, ME);
    const [first, second] = [deposit(1, 10), deposit(2, 20)];
    onChain({ [ME]: [first, second] });
    solana.failWhen((call) => call === `getTransaction ${signatureOf(second)}`);
    await job.run();
    expect(await handle.db.$count(webhookEvents)).toBe(1);

    solana.failWhen(null);
    solana.calls.length = 0;
    await pass(5 * MINUTE);
    await job.run();
    expect(solana.calls).not.toContain(`getTransaction ${signatureOf(first)}`);
    expect(await handle.db.$count(webhookEvents)).toBe(2);
  });

  test("one broken wallet doesn't stop the others", async () => {
    await insertUser(handle.db, "made-up-broken");
    await insertUser(handle.db, ME);
    solana.failWhen((call) => call.endsWith("made-up-broken"));
    await job.run();
    expect(await handle.db.$count(walletChecks)).toBe(1);
  });

  test("three failures in a row end the run, and the next run goes on with other wallets", async () => {
    for (const wallet of ["a", "b", "c", "d"]) await insertUser(handle.db, wallet);
    solana.failWhen((call) => call !== "getHoldings d");
    await job.run();
    expect(solana.calls).toEqual(["getHoldings a", "getHoldings b", "getHoldings c"]);
    await job.run();
    expect(solana.calls).toHaveLength(4);
    expect(await handle.db.$count(walletChecks)).toBe(1);
  });

  test("wallets that always fail wait longer each time, so healthy ones get their turn", async () => {
    for (let i = 0; i < 60; i++) await insertUser(handle.db, `broken-${i}`);
    const healthy = await insertUser(handle.db, ME);
    await book.save(healthy, {
      checkedAt: new Date(0),
      nextCheckAt: new Date(0),
      completeToSlot: null,
      differsSince: null,
    });
    let time = 0;
    const patient = reconcileWalletsJob({
      walletBook: book,
      inbox,
      solana,
      logger: log.logger,
      now: () => time,
    });
    solana.failWhen((call) => call.startsWith("getHoldings broken"));
    for (; time < 30 * MINUTE; time += MINUTE / 2) await patient.run();
    expect(solana.calls).toContain(`getHoldings ${ME}`);

    // Ten minutes, twenty, forty and so on, but never more than four hours.
    const one = "getHoldings broken-0";
    const times: number[] = [];
    solana.calls.length = 0;
    await handle.db.delete(walletChecks);
    await handle.db.execute(sql`delete from users where wallet_address <> 'broken-0'`);
    for (time = 0; time < 20 * 60 * MINUTE; time += 10 * MINUTE) {
      const before = solana.calls.filter((call) => call === one).length;
      await patient.run();
      if (solana.calls.filter((call) => call === one).length > before) times.push(time / MINUTE);
    }
    const pauses = times.slice(1).map((at, i) => at - (times[i] ?? 0));
    expect(Math.max(...pauses)).toBe(240);
    expect(pauses).toEqual([...pauses].sort((a, b) => a - b));
  });

  test("one good check ends the longer waiting", async () => {
    const maya = await insertUser(handle.db, ME);
    let time = 0;
    const patient = reconcileWalletsJob({
      walletBook: book,
      inbox,
      solana,
      logger: log.logger,
      now: () => time,
    });
    solana.failWhen(() => true);
    await patient.run();
    time = 10 * MINUTE;
    await patient.run();
    solana.failWhen(null);
    time = 30 * MINUTE;
    await patient.run();
    expect(await handle.db.$count(walletChecks)).toBe(1);

    await handle.db.delete(walletChecks);
    solana.failWhen(() => true);
    await patient.run();
    solana.failWhen(null);
    time = 40 * MINUTE;
    await patient.run();
    expect((await savedCheck()).userId).toBe(maya);
  });

  test("failures that aren't in a row don't end it", async () => {
    for (const wallet of ["a", "b", "c", "d", "e"]) await insertUser(handle.db, wallet);
    solana.failWhen((call) => !call.endsWith("b") && !call.endsWith("e"));
    await job.run();
    expect(solana.calls).toHaveLength(5);
  });

  test("a database error names no wallet and no amount", async () => {
    await insertUser(handle.db, ME);
    onChain({ [ME]: [deposit(987_654, 10)] });
    await handle.db.execute(
      sql`alter table webhook_events add constraint refuse_all check (attempts < 0) not valid`,
    );
    try {
      await job.run();
    } finally {
      await handle.db.execute(sql`alter table webhook_events drop constraint refuse_all`);
    }
    const written = JSON.stringify(log.lines);
    expect(written).toContain("refuse_all");
    expect(written).not.toContain(ME);
    expect(written).not.toContain("987654");
  });
});

test("after half a minute a run takes no new wallet, so a restart isn't held up", async () => {
  for (const wallet of ["a", "b", "c"]) await insertUser(handle.db, wallet);
  let time = 0;
  const slow = reconcileWalletsJob({
    walletBook: book,
    inbox,
    solana,
    logger: log.logger,
    now: () => time,
  });
  // Every call takes 15 seconds, and none fails.
  solana.failWhen(() => {
    time += 15_000;
    return false;
  });
  await slow.run();
  expect(solana.calls).toEqual(["getHoldings a", "getHoldings b"]);
  await slow.run();
  expect(solana.calls).toHaveLength(3);
  expect(await handle.db.$count(walletChecks)).toBe(3);
});

test("one run takes a limited number of wallets", async () => {
  for (let i = 0; i <= WALLETS_PER_RUN; i++) await insertUser(handle.db, `made-up-${i}`);
  await job.run();
  expect(solana.calls).toHaveLength(WALLETS_PER_RUN);
  await job.run();
  expect(solana.calls).toHaveLength(WALLETS_PER_RUN + 1);
});
