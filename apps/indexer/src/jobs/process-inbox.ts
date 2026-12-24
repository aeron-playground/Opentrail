import type { Logger } from "@repo/server";
import { DrizzleQueryError } from "drizzle-orm";
import { type Inbox, MAX_ATTEMPTS } from "../inbox";
import { normalizeRpcTransaction } from "../ingest/normalize-rpc";
import { type RecordResult, recordTransaction } from "../ingest/record";
import type { Job } from "./scheduler";

// Deposits and trades should show up within a second or two of Helius delivering them.
export const PROCESS_EVERY_MS = 1_000;
const BATCH_SIZE = 50;
// Enough to read what went wrong; the event keeps the full transaction.
const MAX_ERROR_LENGTH = 500;

export type ProcessInboxDeps = {
  inbox: Pick<Inbox, "nextPending" | "complete" | "fail">;
  logger: Logger;
};

// Turns saved Helius deliveries into trades and transfers, oldest first. Each event is processed in its own
// database transaction, so one broken event never undoes or blocks the others.
export function processInboxJob({ inbox, logger }: ProcessInboxDeps): Job {
  return {
    name: "process-inbox",
    everyMs: PROCESS_EVERY_MS,
    run: async () => {
      for (const event of await inbox.nextPending(BATCH_SIZE)) {
        try {
          let saved: RecordResult | undefined;
          await inbox.complete(event.id, async (tx) => {
            saved = await recordTransaction(tx, normalizeRpcTransaction(event.payload));
          });
          // Logged after the commit, so it never reports a row that was rolled back.
          logSaved(logger, event.signature, saved);
        } catch (error) {
          const reason = withoutValues(error);
          const message = reason instanceof Error ? reason.message : String(reason);
          const attempts = await inbox.fail(event.id, message.slice(0, MAX_ERROR_LENGTH));
          const details = { err: reason, eventId: event.id, signature: event.signature, attempts };
          if (attempts >= MAX_ATTEMPTS) {
            logger.error(details, "webhook event set aside after failing too often");
          } else {
            logger.warn(details, "webhook event failed; it will be tried again");
          }
        }
      }
    },
  };
}

function logSaved(logger: Logger, signature: string, saved: RecordResult | undefined) {
  if (!saved) {
    return;
  }
  const { trades, transfers, gaps } = saved;
  if (trades > 0 || transfers > 0) {
    logger.info({ signature, trades, transfers }, "ledger updated");
  }
  if (gaps.length > 0) {
    // Usually a deposit that is still on its way, or that never reached us.
    logger.warn({ signature, mints: gaps }, "more left a wallet than the ledger knew about");
  }
}

// A failed query lists every value it had, wallets and amounts too. What Postgres said is enough.
function withoutValues(error: unknown): unknown {
  return error instanceof DrizzleQueryError ? (error.cause ?? new Error("A query failed")) : error;
}
