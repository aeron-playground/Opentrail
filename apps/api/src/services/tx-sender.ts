// Sends the trades people signed, and follows each one to its end (ADR 0006). One loop looks at
// all of them each second, so the number of calls to Solana's server barely grows with the number
// of trades. The database row is the truth; the live message only repeats it.
import { type Database, type SwapIntent, swapIntents } from "@repo/db";
import type { Logger } from "@repo/server";
import { WS_PROTOCOL_VERSION, type WsServerMessage } from "@repo/shared/ws";
import { and, eq } from "drizzle-orm";
import type { SignatureStatus, SolanaSender } from "../providers/solana/types";
import { failureReason, swapStatusView } from "./swap-status";

const TURN_MS = 1_000;
// In turns: how often a trade is sent again, and the pause between two looks for it in the blocks.
const RESEND_EVERY = 2;
const LOOK_AGAIN_AFTER = 2;
const NEWEST_BLOCK_EVERY = 2;
// In turns: how often to search for trades nobody follows, and when to retry a failed search.
const PICK_UP_EVERY = 15;
const PICK_UP_RETRY = 5;
// Looks in the blocks take one call for each trade, so only this many a turn.
const LOOKS_PER_TURN = 3;
const EMPTY_LOOKS_TO_EXPIRE = 2;
// The logs of a failed trade can arrive just after its status.
const LOOKS_FOR_LOGS = 3;
// Solana's own limit for one status call.
const MAX_STATUSES = 256;
// Longer ago than any turn.
const NEVER = -1_000;

export type TxSender = {
  /** Starts the loop, and takes over every submitted trade that nobody follows. */
  start(): void;
  /**
   * Follows a submitted trade and records how it ends. With the signed transaction it also sends
   * it, again and again until it lands or can't any more.
   */
  follow(intent: SwapIntent, signed: string | null): void;
  /** Ends the loop. Trades still on their way stay submitted, for the next process to take over. */
  stop(): Promise<void>;
};

export type TxSenderDeps = {
  db: Database;
  solana: SolanaSender;
  logger: Logger;
  /** What the Solana server's plan allows, for all trades together. */
  sendsPerSecond: number;
  /** Sends a live message to the person's open apps. */
  publish(userId: string, message: WsServerMessage): void;
  wait?(ms: number): Promise<void>;
};

type Trade = {
  intent: SwapIntent;
  signature: string;
  // null for a trade taken over: signed transactions are never stored, so it's only watched.
  signed: string | null;
  sentAt: number;
  // The first slot known to be past the trade's last block; null while it can still land.
  pastSlot: bigint | null;
  lookedAt: number;
  emptyLooks: number;
  looksForLogs: number;
};

type End =
  | { status: "confirmed" | "expired" }
  | { status: "failed"; error: unknown; logs: readonly string[] };

export function createTxSender({
  db,
  solana,
  logger,
  sendsPerSecond,
  publish,
  wait = Bun.sleep,
}: TxSenderDeps): TxSender {
  const trades = new Map<string, Trade>();
  const stopping = Promise.withResolvers<void>();
  let loop: Promise<void> | null = null;
  let stopped = false;
  let turn = 0;
  let sendsLeft = sendsPerSecond;
  let pickUpAt = 0;

  // Each kind of trouble is logged when it starts, not every second while it lasts.
  const troubles = new Set<string>();
  async function attempt<T>(what: string, task: () => Promise<T>): Promise<T | null> {
    try {
      const result = await task();
      troubles.delete(what);
      return result;
    } catch (error) {
      if (!troubles.has(what)) {
        troubles.add(what);
        logger.warn({ err: error }, `following trades: couldn't ${what}; trying again`);
      }
      return null;
    }
  }

  function announce(intent: SwapIntent) {
    const { status, ...view } = swapStatusView(intent);
    if (status !== "built") {
      publish(intent.userId, { v: WS_PROTOCOL_VERSION, type: "swap.status", ...view, status });
    }
  }

  function send(trade: Trade, signed: string) {
    sendsLeft -= 1;
    trade.sentAt = turn;
    // Not waited for: a slow answer must not hold up the other trades.
    void attempt("send a trade", () => solana.sendTransaction(signed));
  }

  // New trades first, then the ones that waited longest, so a stuck trade never blocks another.
  function sendDue() {
    const due = [...trades.values()]
      .filter((trade) => trade.pastSlot === null && turn - trade.sentAt >= RESEND_EVERY)
      .sort((a, b) => a.sentAt - b.sentAt);
    for (const trade of due) {
      if (trade.signed !== null && sendsLeft > 0) {
        send(trade, trade.signed);
      }
    }
  }

  // Status only moves forward: a trade someone else already finished keeps its end.
  async function finish({ intent: { id } }: Trade, end: End) {
    const failure =
      end.status === "failed"
        ? { errorCode: failureReason(end), errorDetail: JSON.stringify(end.error, bigintAsText) }
        : {};
    const [moved] = await db
      .update(swapIntents)
      .set({ status: end.status, finishedAt: new Date(), ...failure })
      .where(and(eq(swapIntents.id, id), eq(swapIntents.status, "submitted")))
      .returning();
    const [intent] = moved
      ? [moved]
      : await db.select().from(swapIntents).where(eq(swapIntents.id, id));
    trades.delete(id);
    if (intent) {
      logger.info({ intentId: id, status: intent.status, reason: intent.errorCode }, "trade ended");
      announce(intent);
    }
  }
  const record = (trade: Trade, end: End) =>
    attempt("save a trade's end", () => finish(trade, end));

  // Its status says it failed; the logs say why. Without them it's still a failure.
  async function explain(trade: Trade, error: unknown) {
    trade.looksForLogs += 1;
    const landed = await attempt("read a failed trade's logs", () =>
      solana.getLanded(trade.signature),
    );
    if (landed !== null || trade.looksForLogs >= LOOKS_FOR_LOGS) {
      await record(trade, { status: "failed", error, logs: landed?.logs ?? [] });
    }
  }

  // Status answers cover recent trades only, so look in the blocks before calling it expired.
  async function lookInBlocks(trade: Trade) {
    await attempt("look for a trade in the blocks", async () => {
      const landed = await solana.getLanded(trade.signature);
      if (landed !== null) {
        const { error, logs } = landed;
        await record(
          trade,
          error === null ? { status: "confirmed" } : { status: "failed", error, logs },
        );
        return;
      }
      trade.emptyLooks += 1;
      if (trade.emptyLooks >= EMPTY_LOOKS_TO_EXPIRE) {
        await record(trade, { status: "expired" });
      }
    });
  }

  // What this trade needs now, given what a server that had read up to `slot` says about it.
  function nextStep(
    trade: Trade,
    status: SignatureStatus | null,
    slot: bigint,
  ): { looks: boolean; run: () => Promise<unknown> } | null {
    if (status?.confirmationStatus === "confirmed" || status?.confirmationStatus === "finalized") {
      return status.error === null
        ? { looks: false, run: () => record(trade, { status: "confirmed" }) }
        : { looks: true, run: () => explain(trade, status.error) };
    }
    // Seen but not confirmed, or still able to land, or the server is behind and can't know yet.
    if (status !== null || trade.pastSlot === null || slot < trade.pastSlot) {
      return null;
    }
    return { looks: true, run: () => lookInBlocks(trade) };
  }

  async function checkAll() {
    // The ones looked at longest ago first, so each gets its turn.
    const all = [...trades.values()].sort((a, b) => a.lookedAt - b.lookedAt);
    let looksLeft = LOOKS_PER_TURN;
    for (let start = 0; start < all.length; start += MAX_STATUSES) {
      const batch = all.slice(start, start + MAX_STATUSES);
      const answer = await attempt("read the trades' statuses", () =>
        solana.getSignatureStatuses(batch.map(({ signature }) => signature)),
      );
      if (answer === null) {
        return;
      }
      const steps: Promise<unknown>[] = [];
      for (const [index, trade] of batch.entries()) {
        const step = nextStep(trade, answer.statuses[index] ?? null, answer.slot);
        if (step?.looks) {
          if (looksLeft === 0 || turn - trade.lookedAt < LOOK_AGAIN_AFTER) {
            continue;
          }
          looksLeft -= 1;
          trade.lookedAt = turn;
        }
        if (step) {
          steps.push(step.run());
        }
      }
      await Promise.all(steps);
    }
  }

  async function readNewestBlock() {
    const newest = await attempt("read the newest block", () => solana.getNewestBlock());
    for (const trade of newest === null ? [] : trades.values()) {
      if (newest !== null && newest.height > trade.intent.lastValidBlockHeight) {
        trade.pastSlot ??= newest.slot;
      }
    }
  }

  // Trades left by a process that stopped, or taken by one just before it was stopped.
  async function pickUp() {
    const left = await attempt("read the submitted trades", () =>
      db.select().from(swapIntents).where(eq(swapIntents.status, "submitted")),
    );
    pickUpAt = turn + (left === null ? PICK_UP_RETRY : PICK_UP_EVERY);
    const before = trades.size;
    for (const intent of left ?? []) {
      follow(intent, null);
    }
    if (trades.size > before) {
      logger.info({ count: trades.size - before }, "following trades nobody followed");
    }
  }

  async function takeTurn() {
    sendsLeft = sendsPerSecond;
    if (turn >= pickUpAt) {
      await pickUp();
    }
    if (trades.size === 0) {
      return;
    }
    if (turn % NEWEST_BLOCK_EVERY === 0) {
      await readNewestBlock();
    }
    sendDue();
    await checkAll();
  }

  function follow(intent: SwapIntent, signed: string | null) {
    if (stopped || intent.signature === null) {
      return;
    }
    let trade = trades.get(intent.id);
    if (!trade) {
      trade = {
        intent,
        signature: intent.signature,
        signed: null,
        sentAt: NEVER,
        pastSlot: null,
        lookedAt: NEVER,
        emptyLooks: 0,
        looksForLogs: 0,
      };
      trades.set(intent.id, trade);
    }
    // The search can find a trade a moment before its signed copy comes: it's still sent.
    if (signed !== null && trade.signed === null) {
      trade.signed = signed;
      announce(intent);
      if (sendsLeft > 0) {
        send(trade, signed);
      }
    }
  }

  return {
    follow,

    start() {
      loop ??= (async () => {
        for (; !stopped; turn += 1) {
          await takeTurn();
          await Promise.race([wait(TURN_MS), stopping.promise]);
        }
      })();
    },

    async stop() {
      stopped = true;
      stopping.resolve();
      await loop;
    },
  };
}

// Solana's errors carry bigints, which JSON can't write.
const bigintAsText = (_: string, value: unknown) =>
  typeof value === "bigint" ? value.toString() : value;
