// Checks a signed trade is the one we built for this person, then hands it to the sender (ADR 0006).
import {
  type Database,
  postgresErrorCode,
  type SwapIntent,
  swapIntents,
  UNIQUE_VIOLATION,
} from "@repo/db";
import { AppError } from "@repo/server";
import { checkSignedTransaction } from "@repo/solana";
import {
  address,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  getTransactionDecoder,
} from "@solana/kit";
import { and, eq, gt, sql } from "drizzle-orm";
import { type SwapStatusView, swapStatusView } from "./swap-status";
import type { TxSender } from "./tx-sender";

export type SwapSubmit = {
  /** Safe to call again: a trade already submitted answers with where it stands. */
  submit(request: {
    userId: string;
    // From the person's account on the server, never from the request.
    wallet: string;
    id: string;
    // The signed transaction, base64.
    transaction: string;
  }): Promise<SwapStatusView>;
  get(request: { userId: string; id: string }): Promise<SwapStatusView>;
};

export function createSwapSubmit({
  db,
  sender,
  now = () => new Date(),
}: {
  db: Database;
  sender: Pick<TxSender, "follow">;
  now?: () => Date;
}): SwapSubmit {
  // Someone else's trade looks the same as one that doesn't exist.
  async function find(userId: string, id: string): Promise<SwapIntent> {
    const [intent] = await db
      .select()
      .from(swapIntents)
      .where(
        and(eq(swapIntents.id, id), eq(swapIntents.userId, userId), eq(swapIntents.kind, "swap")),
      );
    if (!intent) {
      throw new AppError("NOT_FOUND");
    }
    return intent;
  }

  // In one step, so of two submits at once only one gets the trade; the other gets null. Null too
  // when the price expired on the way here: the app may already have said that nothing was sent.
  async function claim(id: string, signature: string): Promise<SwapIntent | null> {
    try {
      const [claimed] = await db
        .update(swapIntents)
        .set({ status: "submitted", signature, submittedAt: now() })
        .where(
          and(
            eq(swapIntents.id, id),
            eq(swapIntents.status, "built"),
            // The database's clock at this moment, not ours from before a wait.
            gt(swapIntents.expiresAt, sql`clock_timestamp()`),
          ),
        )
        .returning();
      return claimed ?? null;
    } catch (error) {
      // Two quotes made at the same moment can hold the same transaction. Solana runs it once.
      if (postgresErrorCode(error) === UNIQUE_VIOLATION) {
        throw new AppError("QUOTE_EXPIRED", { cause: error });
      }
      throw error;
    }
  }

  return {
    async submit({ userId, wallet, id, transaction }) {
      const intent = await find(userId, id);
      if (intent.status !== "built") {
        return swapStatusView(intent);
      }
      if (intent.expiresAt <= now()) {
        throw new AppError("QUOTE_EXPIRED");
      }
      const check = await checkSignedTransaction({
        base64: transaction,
        messageHash: intent.messageHash,
        signer: address(wallet),
      });
      if (!check.ok) {
        throw new AppError("TX_TAMPERED");
      }
      // Saved before it's sent: if we stop in between, it expires, and nothing was spent.
      const claimed = await claim(id, check.signature);
      if (claimed === null) {
        const current = await find(userId, id);
        // Never "built": the app reads any answer as "taken".
        if (current.status === "built") {
          throw new AppError("QUOTE_EXPIRED");
        }
        return swapStatusView(current);
      }
      sender.follow(claimed, exactForm(transaction));
      return swapStatusView(claimed);
    },

    async get({ userId, id }) {
      return swapStatusView(await find(userId, id));
    },
  };
}

// Our check reads base64 more loosely than Solana's servers do, so what's sent is written anew.
const exactForm = (transaction: string) =>
  getBase64EncodedWireTransaction(
    getTransactionDecoder().decode(getBase64Encoder().encode(transaction)),
  );
