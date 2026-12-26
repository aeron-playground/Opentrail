import {
  type Database,
  type NewWalletCheck,
  swapIntents,
  trades,
  transfers,
  users,
  walletChecks,
  webhookEvents,
} from "@repo/db";
import { and, eq, ne, notInArray, sql } from "drizzle-orm";
import { MAX_ATTEMPTS } from "./inbox";
import { ledgerHoldings } from "./ledger/holdings";

export type DueWallet = {
  userId: string;
  walletAddress: string;
  // Up to this slot the ledger was right, so nothing before it can be missing.
  completeToSlot: bigint | null;
  differsSince: Date | null;
  // When it was picked, by the database clock. A check counts from here, before it asks anything.
  asOf: Date;
};

export type WalletCheckResult = Omit<Required<NewWalletCheck>, "userId">;

// The indexer's way into wallet_checks: which wallets to compare with the chain, and what came out.
export type WalletBook = {
  // Wallets that were never checked first, then the ones that wait longest.
  due(options: { limit: number; skip?: string[] }): Promise<DueWallet[]>;
  // What the ledger says someone held right after a slot.
  holdings(userId: string, slot: bigint): Promise<Map<string, bigint>>;
  // Of these signatures, the ones worth fetching for this person, in the same order.
  unknown(userId: string, signatures: string[]): Promise<string[]>;
  save(userId: string, result: WalletCheckResult): Promise<void>;
};

export function createWalletBook(db: Database): WalletBook {
  return {
    due: ({ limit, skip = [] }) =>
      db
        .select({
          userId: users.id,
          walletAddress: users.walletAddress,
          completeToSlot: walletChecks.completeToSlot,
          differsSince: walletChecks.differsSince,
          asOf: sql<Date>`now()`.mapWith(users.createdAt),
        })
        .from(users)
        .leftJoin(walletChecks, eq(walletChecks.userId, users.id))
        .where(and(ne(users.status, "deleted"), notInArray(users.id, skip), IS_DUE))
        .orderBy(sql`${walletChecks.nextCheckAt} asc nulls first`, users.createdAt)
        .limit(limit),

    holdings: (userId, slot) => ledgerHoldings(db, userId, slot),

    async unknown(userId, signatures) {
      const rows = await db.execute<{ signature: string }>(sql`
        select asked.signature
        from jsonb_array_elements_text(${JSON.stringify(signatures)}::jsonb)
          with ordinality as asked(signature, place)
        where not exists (select 1 from ${trades}
            where ${trades.signature} = asked.signature and ${trades.userId} = ${userId})
          and not exists (select 1 from ${transfers}
            where ${transfers.signature} = asked.signature and ${transfers.userId} = ${userId})
          and not exists (select 1 from ${webhookEvents}
            where ${webhookEvents.provider} = 'solana'
              and ${webhookEvents.signature} = asked.signature)
          and not exists (select 1 from ${webhookEvents}
            where ${webhookEvents.provider} = 'helius'
              and ${webhookEvents.signature} = asked.signature
              and ${webhookEvents.processedAt} is null
              and ${webhookEvents.attempts} < ${MAX_ATTEMPTS})
        order by asked.place`);
      return rows.map(({ signature }) => signature);
    },

    async save(userId, result) {
      await db
        .insert(walletChecks)
        .values({ userId, ...result })
        .onConflictDoUpdate({ target: walletChecks.userId, set: result });
    },
  };
}

// Helius may need a moment before the first message comes, so the check waits that long.
const WATCHED = sql`${users.webhookRegisteredAt} + interval '1 minute'`;
// A webhook brings a trade within seconds. After this long, it's more likely lost.
const LATE = sql`${swapIntents.finishedAt} + interval '2 minutes'`;

const IS_DUE = sql`(
  ${walletChecks.userId} is null
  or ${walletChecks.nextCheckAt} <= now()
  or (${WATCHED} <= now() and ${walletChecks.checkedAt} < ${WATCHED})
  or exists (select 1 from ${swapIntents}
    where ${swapIntents.userId} = ${users.id}
      and ${swapIntents.status} = 'confirmed'
      and ${LATE} <= now()
      and ${swapIntents.finishedAt} > now() - interval '1 day'
      and ${walletChecks.checkedAt} < ${LATE}
      and not exists (select 1 from ${trades}
        where ${trades.signature} = ${swapIntents.signature} and ${trades.userId} = ${users.id}))
)`;
