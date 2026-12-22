import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { type DbHandle, type NewSwapIntent, type SwapIntent, swapIntents, users } from "@repo/db";
import { createTestDb } from "@repo/db/testing";
import { SOL, USDC } from "@repo/solana";
import { eq } from "drizzle-orm";
import { createFakeSolanaSender, type FakeSolanaSender } from "../providers/solana/fake";
import type { SignatureStatus } from "../providers/solana/types";
import { capturedLogger, type SignedTrade, signedTrade } from "../testing";
import { createTxSender, type TxSender } from "./tx-sender";

const LAST_BLOCK = 1_000n;
const PRICE_MOVED = { InstructionError: [3n, { Custom: 6001n }] };
const PRICE_MOVED_LOGS = [
  "Program JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4 failed: custom program error: 0x1771",
];

let handle: DbHandle;
let userId: string;
let trade: SignedTrade;
let solana: FakeSolanaSender;
let sender: TxSender;
let published: { userId: string; status: string; reason: string | null }[];
let logged: Record<string, unknown>[];
// The sender's clock: it moves only when a test says so.
let waiting: (() => void)[];
let waits: number[];

beforeAll(async () => {
  handle = await createTestDb("api");
  trade = await signedTrade();
});

afterAll(async () => {
  await handle.close();
});

beforeEach(async () => {
  await handle.db.delete(swapIntents);
  await handle.db.delete(users);
  const [user] = await handle.db
    .insert(users)
    .values({ privyDid: "did:privy:maya", walletAddress: trade.wallet, username: "maya" })
    .returning();
  if (!user) throw new Error("insert returned no row");
  userId = user.id;
  solana = createFakeSolanaSender();
  published = [];
  waiting = [];
  waits = [];
  const { logger, lines } = capturedLogger();
  logged = lines;
  sender = createTxSender({
    db: handle.db,
    solana,
    logger,
    publish: (to, message) => {
      if (message.type !== "swap.status") throw new Error(`unexpected ${message.type}`);
      published.push({ userId: to, status: message.status, reason: message.reason });
    },
    wait: (ms) =>
      new Promise((resolve) => {
        waits.push(ms);
        waiting.push(resolve);
      }),
  });
});

async function until(check: () => boolean | Promise<boolean>) {
  for (let tries = 0; tries < 400; tries += 1) {
    if (await check()) return;
    await Bun.sleep(2);
  }
  throw new Error("waited too long");
}
// Lets the sender finish its look, then moves the clock to its next one, `count` times.
async function turns(count: number) {
  for (let i = 0; i < count; i += 1) {
    await until(() => waiting.length > 0);
    waiting.shift()?.();
  }
  await until(() => waiting.length > 0);
}
const lastTurn = async () => {
  await until(() => waiting.length > 0);
  waiting.shift()?.();
};
const row = async (id: string) => {
  const [found] = await handle.db.select().from(swapIntents).where(eq(swapIntents.id, id));
  if (!found) throw new Error("the trade is gone");
  return found;
};
const ended = async (id: string) => {
  await until(async () => (await row(id)).status !== "submitted");
  await until(() => published.some(({ status }) => status !== "submitted"));
  return row(id);
};

async function submitted(overrides: Partial<NewSwapIntent> = {}): Promise<SwapIntent> {
  const [intent] = await handle.db
    .insert(swapIntents)
    .values({
      userId,
      side: "buy",
      inputMint: USDC.mint,
      outputMint: SOL.mint,
      inAmountRaw: 25_000_000n,
      expectedOutRaw: 100n,
      minOutRaw: 99n,
      provider: "jupiter",
      messageHash: trade.messageHash,
      lastValidBlockHeight: LAST_BLOCK,
      expiresAt: new Date(),
      status: "submitted",
      signature: trade.signature,
      submittedAt: new Date(),
      ...overrides,
    })
    .returning();
  if (!intent) throw new Error("insert returned no row");
  return intent;
}

const at = (
  confirmationStatus: SignatureStatus["confirmationStatus"],
  error: unknown = null,
): SignatureStatus => ({ confirmationStatus, error });

describe("sending", () => {
  test("sends at once, then every 2 seconds, and stops when confirmed", async () => {
    const intent = await submitted();
    sender.follow(intent, trade.signed);
    await turns(0);
    expect(solana.sent).toEqual([trade.signed]);
    await turns(1);
    expect(solana.sent).toHaveLength(1);
    await turns(1);
    expect(solana.sent).toHaveLength(2);

    solana.statusWith(() => at("confirmed"));
    await lastTurn();
    const done = await ended(intent.id);
    expect(done).toMatchObject({ status: "confirmed", errorCode: null, errorDetail: null });
    expect(done.finishedAt).toBeInstanceOf(Date);
    expect(solana.sent).toHaveLength(2);
    expect(waits).toEqual([1_000, 1_000, 1_000]);
    expect(published).toEqual([
      { userId, status: "submitted", reason: null },
      { userId, status: "confirmed", reason: null },
    ]);
  });

  test("keeps sending after a send fails", async () => {
    solana.failSends(new Error("connection reset"));
    sender.follow(await submitted(), trade.signed);
    await turns(1);
    solana.failSends(null);
    await turns(1);
    expect(solana.sent).toHaveLength(2);
  });

  test("follows a trade once, however often it's asked", async () => {
    const intent = await submitted();
    sender.follow(intent, trade.signed);
    sender.follow(intent, trade.signed);
    await turns(0);
    expect(solana.sent).toHaveLength(1);
  });
});

describe("how a trade ends", () => {
  test("waits while the trade is only processed, even past its last block", async () => {
    const intent = await submitted();
    solana.statusWith(() => at("processed"));
    solana.setBlockHeight(LAST_BLOCK + 1n);
    sender.follow(intent, trade.signed);
    await turns(8);
    expect((await row(intent.id)).status).toBe("submitted");

    solana.statusWith(() => at("finalized"));
    await lastTurn();
    expect((await ended(intent.id)).status).toBe("confirmed");
  });

  test("records a failure with its reason and Solana's error", async () => {
    const intent = await submitted();
    solana.statusWith(() => at("confirmed", PRICE_MOVED));
    solana.landWith(() => ({ error: PRICE_MOVED, logs: PRICE_MOVED_LOGS }));
    sender.follow(intent, trade.signed);
    expect(await ended(intent.id)).toMatchObject({
      status: "failed",
      errorCode: "slippage",
      errorDetail: '{"InstructionError":["3",{"Custom":"6001"}]}',
    });
    expect(published.at(-1)).toEqual({ userId, status: "failed", reason: "slippage" });
  });

  test("asks three times for a failed trade's logs, then calls it unknown", async () => {
    const intent = await submitted();
    let looks = 0;
    solana.statusWith(() => at("confirmed", PRICE_MOVED));
    solana.landWith(() => {
      looks += 1;
      throw new Error("not there yet");
    });
    sender.follow(intent, trade.signed);
    await turns(1);
    expect((await row(intent.id)).status).toBe("submitted");
    await lastTurn();
    expect(await ended(intent.id)).toMatchObject({ status: "failed", errorCode: "unknown" });
    expect(looks).toBe(3);
  });

  test("expires only after two empty looks past the last block", async () => {
    const intent = await submitted();
    let looks = 0;
    solana.landWith(() => {
      looks += 1;
      return null;
    });
    solana.setBlockHeight(LAST_BLOCK);
    sender.follow(intent, trade.signed);
    await turns(3);
    // In its last block it can still land.
    expect([looks, solana.sent.length]).toEqual([0, 2]);

    solana.setBlockHeight(LAST_BLOCK + 1n);
    await turns(2);
    expect([looks, solana.sent.length]).toEqual([1, 2]);
    expect((await row(intent.id)).status).toBe("submitted");
    await lastTurn();
    expect((await ended(intent.id)).status).toBe("expired");
    expect([looks, solana.sent.length]).toEqual([2, 2]);
    expect(published.at(-1)).toEqual({ userId, status: "expired", reason: null });
  });

  test("finds a trade that landed in the last block, on the second look", async () => {
    const intent = await submitted();
    let looks = 0;
    solana.setBlockHeight(LAST_BLOCK + 1n);
    solana.landWith(() => {
      looks += 1;
      return looks === 1 ? null : { error: null, logs: [] };
    });
    sender.follow(intent, trade.signed);
    await turns(3);
    await lastTurn();
    expect((await ended(intent.id)).status).toBe("confirmed");
  });

  test("finds one that landed and failed, too", async () => {
    const intent = await submitted();
    solana.setBlockHeight(LAST_BLOCK + 1n);
    solana.landWith(() => ({ error: PRICE_MOVED, logs: PRICE_MOVED_LOGS }));
    sender.follow(intent, trade.signed);
    await turns(1);
    await lastTurn();
    expect(await ended(intent.id)).toMatchObject({ status: "failed", errorCode: "slippage" });
  });

  test("never moves a finished trade back, and publishes its real end", async () => {
    const intent = await submitted();
    solana.setBlockHeight(LAST_BLOCK + 1n);
    sender.follow(intent, null);
    await turns(1);
    await handle.db
      .update(swapIntents)
      .set({ status: "confirmed" })
      .where(eq(swapIntents.id, intent.id));
    await lastTurn();
    await until(() => published.length > 0);
    expect((await row(intent.id)).status).toBe("confirmed");
    expect(published).toEqual([{ userId, status: "confirmed", reason: null }]);
  });
});

describe("when Solana's server is in trouble", () => {
  test("keeps following, says so once in the log, and never guesses an end", async () => {
    const intent = await submitted();
    solana.setBlockHeight(LAST_BLOCK + 1n);
    solana.statusWith(() => {
      throw new Error("429");
    });
    sender.follow(intent, trade.signed);
    await turns(9);
    expect((await row(intent.id)).status).toBe("submitted");
    expect(logged.filter(({ level }) => level === "warn")).toHaveLength(1);

    solana.statusWith(() => at("confirmed"));
    await lastTurn();
    expect((await ended(intent.id)).status).toBe("confirmed");
  });

  test("looks less often after two minutes", async () => {
    solana.statusWith(() => {
      throw new Error("down");
    });
    sender.follow(await submitted(), null);
    await turns(121);
    expect(waits.slice(118)).toEqual([1_000, 1_000, 15_000, 15_000]);
  });
});

describe("restarts", () => {
  test("resume follows every submitted trade, whatever its age, without sending", async () => {
    const hoursAgo = new Date(Date.now() - 3 * 60 * 60 * 1000);
    const recent = await submitted({ signature: "recent" });
    const old = await submitted({ signature: "old", submittedAt: hoursAgo });
    await submitted({ signature: null, status: "built" });
    await submitted({ signature: "done", status: "confirmed" });
    solana.setBlockHeight(LAST_BLOCK + 1n);
    solana.landWith((signature) => (signature === "old" ? { error: null, logs: [] } : null));

    expect(await sender.resume()).toBe(2);
    await until(async () => (await row(old.id)).status === "confirmed");
    await turns(1);
    await lastTurn();
    await until(async () => (await row(recent.id)).status === "expired");
    expect(solana.sent).toHaveLength(0);
  });

  test("resume tries again while the database doesn't answer", async () => {
    await submitted();
    let tries = 0;
    const flaky = new Proxy(handle.db, {
      get(db, key) {
        if (key === "select" && ++tries <= 2) throw new Error("connection refused");
        return Reflect.get(db, key);
      },
    });
    const patient = createTxSender({
      db: flaky,
      solana,
      logger: capturedLogger().logger,
      publish: () => {},
      wait: async (ms) => void waits.push(ms),
    });
    expect(await patient.resume()).toBe(1);
    expect(waits.slice(0, 2)).toEqual([5_000, 5_000]);
    await patient.stop();
  });

  test("stop ends every loop and leaves the trade as submitted", async () => {
    const intent = await submitted();
    sender.follow(intent, trade.signed);
    await turns(0);
    await sender.stop();
    waiting.shift()?.();
    await Bun.sleep(10);
    expect(solana.sent).toHaveLength(1);
    expect(waits).toHaveLength(1);
    expect((await row(intent.id)).status).toBe("submitted");
  });
});
