import { type Database, positions, trades, transfers, users } from "@repo/db";
import { USDC } from "@repo/solana";
import { eq, ne, TransactionRollbackError } from "drizzle-orm";
import { union } from "drizzle-orm/pg-core";
import { rebuildPosition } from "./positions";

type PositionKey = { userId: string; mint: string };

export type RebuildReport = {
  checked: number;
  // Positions, or results of their sales, that didn't match the ledger.
  wrong: PositionKey[];
};

/**
 * Works out every position again from its trades and transfers. With `check`, nothing is kept.
 * Safe while the indexer runs: it takes one person at a time, and waits for their turn.
 */
export async function rebuildAll(
  db: Database,
  { check }: { check: boolean },
): Promise<RebuildReport> {
  const mintsByUser = new Map<string, string[]>();
  const keys = await allPositions(db);
  for (const { userId, mint } of keys) {
    mintsByUser.set(userId, [...(mintsByUser.get(userId) ?? []), mint]);
  }
  const wrong: PositionKey[] = [];
  for (const [userId, mints] of mintsByUser) {
    for (const mint of await rebuildUser(db, userId, mints, check)) wrong.push({ userId, mint });
  }
  return { checked: keys.length, wrong };
}

// Everything that should have a position, and everything that has one.
async function allPositions(db: Database): Promise<PositionKey[]> {
  const keys = await union(
    db.select({ userId: trades.userId, mint: trades.tokenMint }).from(trades),
    db
      .select({ userId: transfers.userId, mint: transfers.mint })
      .from(transfers)
      .where(ne(transfers.mint, USDC.mint)),
    db.select({ userId: positions.userId, mint: positions.tokenMint }).from(positions),
  );
  return keys.sort((a, b) => (`${a.userId} ${a.mint}` < `${b.userId} ${b.mint}` ? -1 : 1));
}

// The tokens of one person that were wrong.
async function rebuildUser(
  db: Database,
  userId: string,
  mints: string[],
  check: boolean,
): Promise<string[]> {
  const wrong: string[] = [];
  try {
    await db.transaction(async (tx) => {
      await tx
        .select({ id: users.id })
        .from(users)
        .where(eq(users.id, userId))
        .for("no key update");
      for (const mint of mints) {
        if ((await rebuildPosition(tx, userId, mint)).changed) wrong.push(mint);
      }
      // A check does the same work and then takes it back, so it can't miss what a repair would do.
      if (check) tx.rollback();
    });
  } catch (error) {
    if (!(error instanceof TransactionRollbackError)) throw error;
  }
  return wrong;
}
