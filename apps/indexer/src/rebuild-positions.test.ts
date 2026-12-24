import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createDb, type DbHandle, positions, trades, transfers } from "@repo/db";
import { createTestDb, testDatabaseUrl } from "@repo/db/testing";
import { SOL, USDC } from "@repo/solana";
import { and, asc, eq } from "drizzle-orm";
import { normalizeRpcTransaction } from "./ingest/normalize-rpc";
import { recordTransaction } from "./ingest/record";
import { run } from "./rebuild-positions";
import { clearLedger, insertUser, loadFixture } from "./testing";

// Real mainnet accounts from the fixtures (public data). The users owning them are made up.
const BUYER = "5g1mPDQMYUc7ic4DwaSGHkvgdykbFZsjiswR8eKfdn8E";
const SELLER = "m7VmSjdSN6isudY6PVRa7GuZbG8rPBpB2X2DGHR5awz";
const MEW = "MEW1gQWJ3nEXg2qgERiKu7FAFj79PHvQVREQUzScPP5";
const CBBTC = "cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij";

let handle: DbHandle;
let buyer: string;
let seller: string;

beforeAll(async () => {
  handle = await createTestDb("indexer");
});

afterAll(async () => {
  await handle.close();
});

beforeEach(async () => {
  await clearLedger(handle.db);
  buyer = await insertUser(handle.db, BUYER);
  seller = await insertUser(handle.db, SELLER);
  for (const name of ["buy-with-usdc", "sell-for-usdc"]) {
    const normalized = normalizeRpcTransaction(await loadFixture(name));
    await handle.db.transaction((tx) => recordTransaction(tx, normalized));
  }
});

async function command(...args: string[]) {
  const lines: string[] = [];
  const exitCode = await run(args, handle.db, (line) => lines.push(line));
  return { exitCode, output: lines.join("\n") };
}

const saved = async () => ({
  positions: await handle.db
    .select()
    .from(positions)
    .orderBy(asc(positions.userId), asc(positions.tokenMint)),
  trades: await handle.db.select().from(trades).orderBy(asc(trades.id)),
});

const withoutTimes = (state: Awaited<ReturnType<typeof saved>>) => ({
  ...state,
  positions: state.positions.map((position) => ({ ...position, updatedAt: null })),
});

describe("rebuild-positions", () => {
  test("finds nothing to do when every position is right, and leaves the times alone", async () => {
    const before = await saved();
    // Each of the two holds the token they traded, and SOL for the network fee.
    expect(before.positions).toHaveLength(4);

    expect(await command("--check")).toEqual({
      exitCode: 0,
      output: "4 positions checked, all of them right.",
    });
    expect(await command()).toEqual({
      exitCode: 0,
      output: "4 positions checked, all of them right.",
    });
    expect(await saved()).toEqual(before);
  });

  test("--check names a wrong position and changes nothing", async () => {
    await handle.db
      .update(positions)
      .set({ quantityRaw: 7n })
      .where(and(eq(positions.userId, buyer), eq(positions.tokenMint, MEW)));
    const before = await saved();

    const { exitCode, output } = await command("--check");

    expect(exitCode).toBe(1);
    expect(output).toBe(
      `Wrong: user ${buyer}, token ${MEW}\n4 positions checked, 1 wrong. Run it again without --check to repair.`,
    );
    expect(await saved()).toEqual(before);
  });

  test("without --check it repairs them, and says which", async () => {
    const right = withoutTimes(await saved());
    await handle.db.update(positions).set({ costBasisMicro: 0n, quantityRaw: 7n });
    await handle.db.update(trades).set({ realizedPnlMicro: null });

    const { exitCode, output } = await command();

    expect(exitCode).toBe(0);
    expect(output).toContain(`Repaired: user ${seller}, token ${CBBTC}`);
    expect(output).toEndWith("4 positions checked, 4 repaired.");
    expect(withoutTimes(await saved())).toEqual(right);
  });

  test("rebuilding everything from nothing gives the very same rows", async () => {
    const right = withoutTimes(await saved());
    await handle.db.delete(positions);
    await handle.db.update(trades).set({ realizedPnlMicro: null });

    expect((await command("--check")).exitCode).toBe(1);
    expect(await handle.db.$count(positions)).toBe(0);
    expect((await command()).output).toEndWith("4 positions checked, 4 repaired.");
    expect(withoutTimes(await saved())).toEqual(right);
  });

  test("removes a position that has no trade or transfer behind it", async () => {
    await handle.db.insert(positions).values({
      userId: buyer,
      tokenMint: "made-up-mint",
      quantityRaw: 1n,
      costBasisMicro: 0n,
      realizedPnlMicro: 0n,
      firstAcquiredAt: new Date(0),
    });

    expect((await command("--check")).output).toContain("token made-up-mint");
    expect(await handle.db.$count(positions)).toBe(5);
    expect((await command()).output).toEndWith("5 positions checked, 1 repaired.");
    expect(await handle.db.$count(positions)).toBe(4);
  });

  test("makes no position for USDC, which is cash", async () => {
    await handle.db.insert(transfers).values({
      userId: buyer,
      walletAddress: BUYER,
      signature: "made-up",
      slot: 1n,
      blockTime: new Date(0),
      direction: "in",
      mint: USDC.mint,
      amountRaw: 1n,
      kind: "deposit",
      usdValueMicro: 1n,
    });
    expect((await command()).output).toBe("4 positions checked, all of them right.");
    expect(await handle.db.$count(positions)).toBe(4);
  });

  test("one wrong position doesn't touch the others", async () => {
    const [sol] = await handle.db
      .select()
      .from(positions)
      .where(and(eq(positions.userId, seller), eq(positions.tokenMint, SOL.mint)));
    await handle.db.delete(positions).where(eq(positions.userId, buyer));

    await command();

    const [after] = await handle.db
      .select()
      .from(positions)
      .where(and(eq(positions.userId, seller), eq(positions.tokenMint, SOL.mint)));
    expect(after).toEqual(sol);
  });

  test("waits for a trade that is being saved, and doesn't undo it", async () => {
    const again = {
      ...normalizeRpcTransaction(await loadFixture("buy-with-usdc")),
      signature: "made-up-second-buy",
    };
    const indexer = createDb(testDatabaseUrl("indexer"), { maxConnections: 1 });
    const recorded = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    try {
      const saving = indexer.db.transaction(async (tx) => {
        await recordTransaction(tx, again);
        recorded.resolve();
        await finish.promise;
      });
      await recorded.promise;
      const rebuilding = command();
      // Long enough for the rebuild to reach the lock.
      await Bun.sleep(200);
      finish.resolve();
      await saving;
      expect((await rebuilding).output).toBe("4 positions checked, all of them right.");
    } finally {
      finish.resolve();
      await indexer.close();
    }
    const [mew] = await handle.db.select().from(positions).where(eq(positions.tokenMint, MEW));
    expect(mew?.quantityRaw).toBe(2n * 996_506_341n);
  });

  test("a run that breaks ends with another code than wrong positions", async () => {
    // Nothing listens on port 1, so the script can't reach its database.
    const script = Bun.spawn(
      [process.execPath, `${import.meta.dir}/rebuild-positions.ts`, "--check"],
      {
        env: { DATABASE_URL: "postgres://app:app@localhost:1/none" },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    expect(await script.exited).toBe(2);
    expect(await new Response(script.stdout).text()).toBe("");
    expect(await new Response(script.stderr).text()).not.toBe("");
  });

  test("a problem on the way is an error, never 'all right'", async () => {
    // More dollars than the column can hold, once both are added up.
    await handle.db.update(trades).set({ usdValueMicro: 9_000_000_000_000_000_000n });
    const [row] = await handle.db.select().from(trades).where(eq(trades.side, "buy"));
    if (!row) throw new Error("the buy wasn't saved");
    await handle.db.insert(trades).values({ ...row, id: undefined, signature: "made-up" });

    await expect(command()).rejects.toThrow();
    await expect(command("--check")).rejects.toThrow();
  });

  test("an empty ledger is fine", async () => {
    await clearLedger(handle.db);
    expect(await command("--check")).toEqual({
      exitCode: 0,
      output: "0 positions checked, all of them right.",
    });
  });

  test.each([[["--chekc"]], [["--check", "now"]], [["repair"]]])(
    "doesn't guess what %p means",
    async (args) => {
      await handle.db.delete(positions);
      const { exitCode, output } = await command(...args);
      expect(exitCode).toBe(2);
      expect(output).toStartWith("Usage:");
      expect(await handle.db.$count(positions)).toBe(0);
    },
  );
});
