import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import {
  type Database,
  type DbHandle,
  type NewSwapIntent,
  type SwapIntent,
  swapIntents,
  users,
} from "@repo/db";
import { createTestDb } from "@repo/db/testing";
import { SOL, USDC } from "@repo/solana";
import { eq } from "drizzle-orm";
import { createFakeSolanaSender, type FakeSolanaSender } from "../providers/solana/fake";
import type { SignatureStatus } from "../providers/solana/types";
import { capturedLogger, type SignedTrade, signedTrade } from "../testing";
import { createTxSender, type TxSender } from "./tx-sender";

// A trade can land up to this height. The block after it is far along in slots, as on mainnet.
const LAST_BLOCK = 1_000n;
const IN_TIME = { height: LAST_BLOCK, slot: 5_000n };
const TOO_LATE = { height: LAST_BLOCK + 1n, slot: 5_001n };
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

function newSender(overrides: { db?: Database; sendsPerSecond?: number } = {}) {
  const { logger, lines } = capturedLogger();
  logged = lines;
  return createTxSender({
    db: handle.db,
    solana,
    logger,
    sendsPerSecond: 100,
    publish: (to, message) => {
      if (message.type !== "swap.status") throw new Error(`unexpected ${message.type}`);
      published.push({ userId: to, status: message.status, reason: message.reason });
    },
    wait: (ms) =>
      new Promise((resolve) => {
        waits.push(ms);
        waiting.push(resolve);
      }),
    ...overrides,
  });
}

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
  solana.setNewestBlock(IN_TIME);
  published = [];
  waiting = [];
  waits = [];
  sender = newSender();
});

afterEach(() => sender.stop());

async function until(check: () => boolean | Promise<boolean>) {
  for (let tries = 0; tries < 400; tries += 1) {
    if (await check()) return;
    await Bun.sleep(2);
  }
  throw new Error("waited too long");
}
// Lets the sender finish its turn, then moves the clock to the next one, `count` times.
async function turns(count: number) {
  for (let i = 0; i < count; i += 1) {
    await until(() => waiting.length > 0);
    waiting.shift()?.();
  }
  await until(() => waiting.length > 0);
}
async function started() {
  sender.start();
  await turns(0);
}
const row = async (id: string) => {
  const [found] = await handle.db.select().from(swapIntents).where(eq(swapIntents.id, id));
  if (!found) throw new Error("the trade is gone");
  return found;
};
const statusOf = async (id: string) => (await row(id)).status;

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
    await started();
    const intent = await submitted();
    sender.follow(intent, trade.signed);
    expect(solana.sent).toEqual([trade.signed]);
    await turns(1);
    expect(solana.sent).toHaveLength(1);
    await turns(1);
    expect(solana.sent).toHaveLength(2);

    solana.statusWith(() => at("confirmed"));
    await turns(3);
    const done = await row(intent.id);
    expect(done).toMatchObject({ status: "confirmed", errorCode: null, errorDetail: null });
    expect(done.finishedAt).toBeInstanceOf(Date);
    expect(solana.sent).toHaveLength(2);
    expect(new Set(waits)).toEqual(new Set([1_000]));
    expect(published).toEqual([
      { userId, status: "submitted", reason: null },
      { userId, status: "confirmed", reason: null },
    ]);
  });

  test("keeps sending after a send fails", async () => {
    await started();
    solana.failSends(new Error("connection reset"));
    sender.follow(await submitted(), trade.signed);
    await turns(1);
    solana.failSends(null);
    await turns(1);
    expect(solana.sent).toHaveLength(2);
  });

  test("keeps sending while the newest block can't be read", async () => {
    await started();
    const intent = await submitted();
    solana.failNewestBlock(new Error("429"));
    sender.follow(intent, trade.signed);
    await turns(8);
    expect(solana.sent).toHaveLength(5);
    expect(await statusOf(intent.id)).toBe("submitted");
  });

  test("follows a trade once, however often it's asked", async () => {
    await started();
    const intent = await submitted();
    sender.follow(intent, trade.signed);
    sender.follow(intent, trade.signed);
    await turns(1);
    expect(solana.sent).toHaveLength(1);
    expect(solana.statusReads).toEqual([[trade.signature]]);
  });

  test("within the limit, a new trade goes first and the others take turns", async () => {
    sender = newSender({ sendsPerSecond: 1 });
    await started();
    const [a, b, c] = [trade, await signedTrade(), await signedTrade()];
    const follow = async ({ signature, signed }: SignedTrade) =>
      sender.follow(await submitted({ signature }), signed);
    const names = new Map<string, string>([
      [a.signed, "a"],
      [b.signed, "b"],
      [c.signed, "c"],
    ]);
    await follow(a);
    await follow(b);
    await turns(1);
    await follow(c);
    await turns(5);
    expect(solana.sent.map((signed) => names.get(signed)).join("")).toBe("abcabca");
  });
});

describe("how a trade ends", () => {
  beforeEach(started);

  test("waits while the trade is only processed, even past its last block", async () => {
    const intent = await submitted();
    solana.statusWith(() => at("processed"));
    solana.setNewestBlock(TOO_LATE);
    sender.follow(intent, trade.signed);
    await turns(8);
    expect(await statusOf(intent.id)).toBe("submitted");
    solana.statusWith(() => at("finalized"));
    await turns(1);
    expect(await statusOf(intent.id)).toBe("confirmed");
  });

  test("records a failure with its reason and Solana's error", async () => {
    const intent = await submitted();
    solana.statusWith(() => at("confirmed", PRICE_MOVED));
    solana.landWith(() => ({ error: PRICE_MOVED, logs: PRICE_MOVED_LOGS }));
    sender.follow(intent, trade.signed);
    await turns(1);
    expect(await row(intent.id)).toMatchObject({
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
    await turns(4);
    expect([looks, await statusOf(intent.id)]).toEqual([2, "submitted"]);
    await turns(1);
    expect(looks).toBe(3);
    expect(await row(intent.id)).toMatchObject({ status: "failed", errorCode: "unknown" });
  });

  test("expires only after two empty looks past the last block", async () => {
    const intent = await submitted();
    let looks = 0;
    solana.landWith(() => {
      looks += 1;
      return null;
    });
    sender.follow(intent, trade.signed);
    await turns(3);
    // In its last block it can still land.
    expect([looks, solana.sent.length]).toEqual([0, 2]);

    solana.setNewestBlock(TOO_LATE);
    await turns(2);
    expect([looks, solana.sent.length, await statusOf(intent.id)]).toEqual([1, 2, "submitted"]);
    await turns(1);
    expect([looks, solana.sent.length, await statusOf(intent.id)]).toEqual([2, 2, "expired"]);
    expect(published.at(-1)).toEqual({ userId, status: "expired", reason: null });
  });

  test("doesn't believe a server that hasn't read past the last block yet", async () => {
    const intent = await submitted();
    solana.setNewestBlock(TOO_LATE);
    solana.setStatusSlot(TOO_LATE.slot - 1n);
    sender.follow(intent, trade.signed);
    await turns(30);
    expect(await statusOf(intent.id)).toBe("submitted");

    // It catches up, and the trade was there all along.
    solana.setStatusSlot(TOO_LATE.slot);
    solana.statusWith(() => at("confirmed"));
    await turns(1);
    expect(await statusOf(intent.id)).toBe("confirmed");
  });

  test("finds a trade that landed in the last block, on the second look", async () => {
    const intent = await submitted();
    let looks = 0;
    solana.setNewestBlock(TOO_LATE);
    solana.landWith(() => {
      looks += 1;
      return looks === 1 ? null : { error: null, logs: [] };
    });
    sender.follow(intent, trade.signed);
    await turns(4);
    expect(await statusOf(intent.id)).toBe("confirmed");
  });

  test("finds one that landed and failed, too", async () => {
    const intent = await submitted();
    solana.setNewestBlock(TOO_LATE);
    solana.landWith(() => ({ error: PRICE_MOVED, logs: PRICE_MOVED_LOGS }));
    sender.follow(intent, trade.signed);
    await turns(2);
    expect(await row(intent.id)).toMatchObject({ status: "failed", errorCode: "slippage" });
  });

  test("never moves a finished trade back, and publishes its real end", async () => {
    const intent = await submitted();
    solana.setNewestBlock(TOO_LATE);
    sender.follow(intent, null);
    await turns(3);
    await handle.db
      .update(swapIntents)
      .set({ status: "confirmed" })
      .where(eq(swapIntents.id, intent.id));
    await turns(1);
    expect(await statusOf(intent.id)).toBe("confirmed");
    expect(published).toEqual([{ userId, status: "confirmed", reason: null }]);
  });
});

describe("when Solana's server is in trouble", () => {
  beforeEach(started);

  test("keeps following, says so once in the log, and never guesses an end", async () => {
    const intent = await submitted();
    solana.setNewestBlock(TOO_LATE);
    solana.statusWith(() => {
      throw new Error("429");
    });
    sender.follow(intent, trade.signed);
    await turns(9);
    expect(await statusOf(intent.id)).toBe("submitted");
    expect(logged.filter(({ level }) => level === "warn")).toHaveLength(1);

    solana.statusWith(() => at("confirmed"));
    await turns(1);
    expect(await statusOf(intent.id)).toBe("confirmed");
  });

  test("a failed look in the blocks doesn't count as an empty one", async () => {
    const intent = await submitted();
    solana.setNewestBlock(TOO_LATE);
    solana.landWith(() => {
      throw new Error("429");
    });
    sender.follow(intent, trade.signed);
    await turns(12);
    expect(await statusOf(intent.id)).toBe("submitted");
  });

  test("an unknown newest block doesn't count as past the last one", async () => {
    const intent = await submitted();
    solana.failNewestBlock(new Error("429"));
    sender.follow(intent, trade.signed);
    await turns(12);
    expect(await statusOf(intent.id)).toBe("submitted");
  });

  test("one trade's trouble doesn't hold up another", async () => {
    const stuck = await submitted({ signature: "stuck" });
    const fine = await submitted({ signature: "fine" });
    solana.setNewestBlock(TOO_LATE);
    solana.landWith((signature) => {
      if (signature === "stuck") throw new Error("unreadable");
      return { error: null, logs: [] };
    });
    sender.follow(stuck, null);
    sender.follow(fine, null);
    await turns(2);
    expect([await statusOf(stuck.id), await statusOf(fine.id)]).toEqual(["submitted", "confirmed"]);
  });
});

describe("trades nobody follows", () => {
  test("at start, takes every submitted trade, whatever its age, without sending it", async () => {
    const hoursAgo = new Date(Date.now() - 3 * 60 * 60 * 1000);
    const recent = await submitted({ signature: "recent" });
    const old = await submitted({ signature: "old", submittedAt: hoursAgo });
    await submitted({ signature: null, status: "built" });
    await submitted({ signature: "done", status: "confirmed" });
    solana.setNewestBlock(TOO_LATE);
    solana.landWith((signature) => (signature === "old" ? { error: null, logs: [] } : null));

    await started();
    expect(solana.statusReads[0]?.toSorted()).toEqual(["old", "recent"]);
    await turns(4);
    expect([await statusOf(old.id), await statusOf(recent.id)]).toEqual(["confirmed", "expired"]);
    expect(solana.sent).toHaveLength(0);
  });

  // Such as one that a process took just before it was stopped by a deploy.
  test("finds one within 15 seconds, without a restart", async () => {
    await started();
    const orphan = await submitted();
    solana.statusWith(() => at("confirmed"));
    await turns(14);
    expect(await statusOf(orphan.id)).toBe("submitted");
    await turns(1);
    expect(await statusOf(orphan.id)).toBe("confirmed");
  });

  test("still sends a trade that was found before its signed copy came", async () => {
    const intent = await submitted();
    await started();
    expect(solana.sent).toHaveLength(0);
    sender.follow(intent, trade.signed);
    expect(solana.sent).toEqual([trade.signed]);
  });

  test("asks about 30 of them in one call, and looks up only 3 a turn", async () => {
    let looks = 0;
    const left = Array.from({ length: 30 }, (_, n) => submitted({ signature: `left-${n}` }));
    const ids = (await Promise.all(left)).map(({ id }) => id);
    solana.setNewestBlock(TOO_LATE);
    solana.landWith(() => {
      looks += 1;
      return null;
    });
    await started();
    expect(solana.statusReads.map((signatures) => signatures.length)).toEqual([30]);
    for (let turn = 1; looks < 60; turn += 1) {
      expect(looks).toBe(3 * turn);
      await turns(1);
    }
    expect(new Set(await Promise.all(ids.map(statusOf)))).toEqual(new Set(["expired"]));
  });

  test("tries again while the database doesn't answer", async () => {
    let tries = 0;
    const flaky = new Proxy(handle.db, {
      get(db, key) {
        if (key === "select" && ++tries <= 2) throw new Error("connection refused");
        return Reflect.get(db, key);
      },
    });
    sender = newSender({ db: flaky });
    const intent = await submitted();
    solana.statusWith(() => at("confirmed"));
    await started();
    await turns(10);
    expect(await statusOf(intent.id)).toBe("confirmed");
    expect(logged.filter(({ level }) => level === "warn")).toHaveLength(1);
  });

  test("asks Solana nothing while there are no trades", async () => {
    await started();
    await turns(20);
    expect(solana.statusReads).toEqual([]);
  });
});

test("stop ends the loop and leaves the trade as submitted", async () => {
  await started();
  const intent = await submitted();
  sender.follow(intent, trade.signed);
  await sender.stop();
  waiting.shift()?.();
  await Bun.sleep(10);
  expect(solana.sent).toHaveLength(1);
  expect(waits).toHaveLength(1);
  expect(await statusOf(intent.id)).toBe("submitted");
  // After it, a trade is left for the next process.
  sender.follow(await submitted({ signature: "late" }), trade.signed);
  expect(solana.sent).toHaveLength(1);
});
