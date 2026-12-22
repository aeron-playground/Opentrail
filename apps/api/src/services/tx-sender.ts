// Sends the trades people signed, and follows each one to its end (ADR 0006): one small loop per
// trade. The database row is the truth; the live message only repeats it.
import { type Database, type SwapIntent, swapIntents } from "@repo/db";
import type { Logger } from "@repo/server";
import type { SwapFailureReason } from "@repo/shared";
import { WS_PROTOCOL_VERSION, type WsServerMessage } from "@repo/shared/ws";
import { and, eq } from "drizzle-orm";
import type { SolanaSender } from "../providers/solana/types";
import { failureReason, swapStatusView } from "./swap-status";

// One look at a trade each second; every second look also reads the block height and sends again.
const LOOK_MS = 1_000;
// A trade is decided in about 30 seconds. After 2 minutes Solana's server is in trouble: ask less.
const PATIENT_LOOKS = 120;
const SLOW_LOOK_MS = 15_000;
// Servers can be a little behind each other, so one empty look doesn't prove a trade never landed.
const EMPTY_LOOKS_TO_EXPIRE = 2;
// The logs of a failed trade can arrive just after its status.
const LOOKS_FOR_LOGS = 3;
// How long `resume` waits for a database that doesn't answer yet.
const RESUME_RETRY_MS = 5_000;

export type TxSender = {
  /**
   * Follows a submitted trade in the background and records how it ends. With the signed
   * transaction it also sends it, again and again until it lands or can't any more.
   */
  follow(intent: SwapIntent, signed: string | null): void;
  /**
   * Follows every trade an earlier process left as submitted, and gives their count, trying until
   * the database answers. They aren't sent again: signed transactions are never stored.
   */
  resume(): Promise<number>;
  /** Ends every loop. Trades still on their way stay submitted, for `resume` to pick up. */
  stop(): Promise<void>;
};

export type TxSenderDeps = {
  db: Database;
  solana: SolanaSender;
  logger: Logger;
  /** Sends a live message to the person's open apps. */
  publish(userId: string, message: WsServerMessage): void;
  wait?(ms: number): Promise<void>;
};

type End =
  | { status: "confirmed" | "expired" }
  | { status: "failed"; reason: SwapFailureReason; error: unknown };

export function createTxSender({
  db,
  solana,
  logger,
  publish,
  wait = Bun.sleep,
}: TxSenderDeps): TxSender {
  const following = new Map<string, Promise<void>>();
  const stopping = Promise.withResolvers<void>();
  let stopped = false;

  function announce(intent: SwapIntent) {
    const { status, ...view } = swapStatusView(intent);
    if (status !== "built") {
      publish(intent.userId, { v: WS_PROTOCOL_VERSION, type: "swap.status", ...view, status });
    }
  }

  // Status only moves forward: a trade someone else already finished keeps its end.
  async function finish(id: string, end: End) {
    const failure =
      end.status === "failed"
        ? { errorCode: end.reason, errorDetail: JSON.stringify(end.error, bigintAsText) }
        : {};
    const [moved] = await db
      .update(swapIntents)
      .set({ status: end.status, finishedAt: new Date(), ...failure })
      .where(and(eq(swapIntents.id, id), eq(swapIntents.status, "submitted")))
      .returning();
    const [intent] = moved
      ? [moved]
      : await db.select().from(swapIntents).where(eq(swapIntents.id, id));
    if (intent) {
      logger.info({ intentId: id, status: intent.status, reason: intent.errorCode }, "trade ended");
      announce(intent);
    }
  }

  async function run(intent: SwapIntent, signature: string, signed: string | null) {
    let emptyLooks = 0;
    let looksForLogs = 0;
    let warned = false;

    // Once for each trade: an outage would fill the log otherwise.
    const warn = (error: unknown, message: string) => {
      if (!warned) {
        warned = true;
        logger.warn({ err: error, intentId: intent.id }, message);
      }
    };
    const send = async (transaction: string) => {
      try {
        await solana.sendTransaction(transaction);
      } catch (error) {
        warn(error, "sending a trade failed; it's sent again until it can't land");
      }
    };

    async function explained(error: unknown): Promise<End | null> {
      looksForLogs += 1;
      const landed = await solana.getLanded(signature).catch(() => null);
      if (landed === null && looksForLogs < LOOKS_FOR_LOGS) {
        return null;
      }
      return {
        status: "failed",
        reason: failureReason({ error, logs: landed?.logs ?? [] }),
        error,
      };
    }

    // How the trade ended, or null while that isn't certain.
    async function look(turn: number): Promise<End | null> {
      const every2nd = turn % 2 === 0;
      // The first send doesn't wait for the block height: it was checked when the quote was made.
      const first = turn === 0 && signed !== null;
      const past =
        every2nd && !first && (await solana.getBlockHeight()) > intent.lastValidBlockHeight;
      const [status] = await Promise.all([
        solana.getSignatureStatus(signature),
        every2nd && !past && signed !== null ? send(signed) : undefined,
      ]);
      if (
        status?.confirmationStatus === "confirmed" ||
        status?.confirmationStatus === "finalized"
      ) {
        return status.error === null ? { status: "confirmed" } : explained(status.error);
      }
      // Seen but not confirmed yet, or not seen and still able to land.
      if (status !== null || !past) {
        return null;
      }
      // Status answers cover recent trades only, so look in the blocks before calling it expired.
      const landed = await solana.getLanded(signature);
      if (landed !== null) {
        return landed.error === null
          ? { status: "confirmed" }
          : { status: "failed", reason: failureReason(landed), error: landed.error };
      }
      emptyLooks += 1;
      return emptyLooks >= EMPTY_LOOKS_TO_EXPIRE ? { status: "expired" } : null;
    }

    for (let turn = 0; !stopped; turn += 1) {
      try {
        const end = await look(turn);
        if (end !== null) {
          await finish(intent.id, end);
          return;
        }
      } catch (error) {
        warn(error, "couldn't look at a trade; trying again");
      }
      const pause = turn < PATIENT_LOOKS ? LOOK_MS : SLOW_LOOK_MS;
      await Promise.race([wait(pause), stopping.promise]);
    }
  }

  function follow(intent: SwapIntent, signed: string | null) {
    if (stopped || intent.signature === null || following.has(intent.id)) {
      return;
    }
    if (signed !== null) {
      announce(intent);
    }
    const loop = run(intent, intent.signature, signed).finally(() => following.delete(intent.id));
    following.set(intent.id, loop);
  }

  return {
    follow,

    async resume() {
      while (!stopped) {
        try {
          const left = await db
            .select()
            .from(swapIntents)
            .where(eq(swapIntents.status, "submitted"));
          for (const intent of left) {
            follow(intent, null);
          }
          return left.length;
        } catch (error) {
          logger.warn({ err: error }, "can't read the trades left to follow yet; trying again");
          await Promise.race([wait(RESUME_RETRY_MS), stopping.promise]);
        }
      }
      return 0;
    },

    async stop() {
      stopped = true;
      stopping.resolve();
      await Promise.all(following.values());
    },
  };
}

// Solana's errors carry bigints, which JSON can't write.
const bigintAsText = (_: string, value: unknown) =>
  typeof value === "bigint" ? value.toString() : value;
