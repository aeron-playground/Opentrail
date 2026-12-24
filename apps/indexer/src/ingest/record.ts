// Saves what one transaction means for our users. It runs inside the inbox's database transaction,
// so the rows and the notifications count only once the event is marked processed too.
import {
  BALANCE_CHANGED_CHANNEL,
  type NewTrade,
  type NewTransfer,
  swapIntents,
  type Transaction,
  trades,
  transfers,
  users,
} from "@repo/db";
import { marketValue } from "@repo/pnl";
import { USDC } from "@repo/solana";
import { and, eq, inArray, sql } from "drizzle-orm";
import { rebuildPosition } from "../ledger/positions";
import { priceAt } from "../ledger/price-at";
import { type Asset, classify, type Movement } from "./classify";
import type { NormalizedTx } from "./normalize-rpc";

export type RecordResult = {
  // New rows only: a transaction seen before adds none.
  trades: number;
  transfers: number;
  usersNotified: number;
  // Tokens this transaction spent although the ledger never saw enough of them arrive.
  gaps: string[];
};

type OurUser = { id: string; walletAddress: string };
type Trade = Extract<Movement, { type: "trade" }>;
type Transfer = Extract<Movement, { type: "transfer" }>;

export async function recordTransaction(
  tx: Transaction,
  normalized: NormalizedTx,
): Promise<RecordResult> {
  const result: RecordResult = { trades: 0, transfers: 0, usersNotified: 0, gaps: [] };
  for (const user of await lockOurUsers(tx, normalized)) {
    const saved = await recordForUser(tx, normalized, user);
    result.trades += saved.trades;
    result.transfers += saved.transfers;
    result.gaps.push(...saved.gaps);
    // Something changed in this wallet, so its owner's balances and positions are worth reading
    // again. Postgres sends these at commit, never before.
    await tx.execute(sql`select pg_notify(${BALANCE_CHANGED_CHANNEL}, ${user.id})`);
    result.usersNotified += 1;
  }
  return result;
}

// Locked until commit, so two transactions of one person can't work out a position side by side.
// Always in the same order, so two workers can't wait for each other forever.
async function lockOurUsers(tx: Transaction, normalized: NormalizedTx): Promise<OurUser[]> {
  const wallets = new Set(
    [...normalized.tokenDeltas, ...normalized.solDeltas].map((delta) => delta.owner),
  );
  if (wallets.size === 0) {
    return [];
  }
  return tx
    .select({ id: users.id, walletAddress: users.walletAddress })
    .from(users)
    .where(inArray(users.walletAddress, [...wallets]))
    .orderBy(users.id)
    .for("no key update");
}

async function recordForUser(tx: Transaction, normalized: NormalizedTx, user: OurUser) {
  const movements = classify(normalized, user.walletAddress);
  // Everything a transaction means is saved at once, so any row of it means all of them are there.
  if (movements.length === 0 || (await isRecorded(tx, normalized.signature, user.id))) {
    return { trades: 0, transfers: 0, gaps: [] };
  }
  const { tradeRows, transferRows } = await rowsOf(tx, normalized, user, movements);
  if (tradeRows.length > 0) await tx.insert(trades).values(tradeRows).onConflictDoNothing();
  if (transferRows.length > 0) {
    await tx.insert(transfers).values(transferRows).onConflictDoNothing();
  }
  const mints = new Set([
    ...tradeRows.map((row) => row.tokenMint),
    ...transferRows.map((row) => row.mint),
  ]);
  // USDC is cash: worth itself, so it has no cost and no result.
  mints.delete(USDC.mint);
  const gaps: string[] = [];
  for (const mint of [...mints].sort()) {
    const rebuilt = await rebuildPosition(tx, user.id, mint);
    if (rebuilt.gaps.includes(normalized.signature)) gaps.push(mint);
  }
  return { trades: tradeRows.length, transfers: transferRows.length, gaps };
}

async function isRecorded(tx: Transaction, signature: string, userId: string): Promise<boolean> {
  const [trade] = await tx
    .select({ id: trades.id })
    .from(trades)
    .where(and(eq(trades.signature, signature), eq(trades.userId, userId)))
    .limit(1);
  const [transfer] = await tx
    .select({ id: transfers.id })
    .from(transfers)
    .where(and(eq(transfers.signature, signature), eq(transfers.userId, userId)))
    .limit(1);
  return trade !== undefined || transfer !== undefined;
}

async function rowsOf(
  tx: Transaction,
  normalized: NormalizedTx,
  user: OurUser,
  movements: Movement[],
): Promise<{ tradeRows: NewTrade[]; transferRows: NewTransfer[] }> {
  const { signature, slot, indexInBlock, blockTime } = normalized;
  const row = {
    userId: user.id,
    walletAddress: user.walletAddress,
    signature,
    slot,
    indexInBlock,
    blockTime,
  };
  const worth = async ({ mint, decimals, amountRaw }: Asset): Promise<bigint | null> => {
    const price = await priceAt(tx, mint, blockTime);
    return price === null ? null : marketValue(amountRaw, decimals, price);
  };
  const transferRow = async (moved: Omit<Transfer, "type">): Promise<NewTransfer> => ({
    ...row,
    direction: moved.direction,
    kind: moved.kind,
    mint: moved.asset.mint,
    amountRaw: moved.asset.amountRaw,
    counterparty: moved.counterparty,
    usdValueMicro: await worth(moved.asset),
  });

  const intent = await intentOf(tx, signature, user.id);
  const tradeRows: NewTrade[] = [];
  const transferRows: NewTransfer[] = [];
  for (const movement of movements) {
    if (movement.type === "transfer") {
      transferRows.push(await transferRow(movement));
      continue;
    }
    const value = await worthOfTrade(movement, worth);
    if (value === null) {
      // No price for either token: it moved, but we can't say what it cost.
      const direction = movement.side === "buy" ? "in" : "out";
      const asset = movement.token;
      transferRows.push(await transferRow({ direction, kind: "other", asset, counterparty: null }));
      continue;
    }
    tradeRows.push({
      ...row,
      side: movement.side,
      tokenMint: movement.token.mint,
      tokenAmountRaw: movement.token.amountRaw,
      quoteMint: movement.quote.mint,
      quoteAmountRaw: movement.quote.amountRaw,
      usdValueMicro: value,
      valuation: movement.quote.mint === USDC.mint ? "exact" : "estimated",
      source: intent ? "app" : "external",
      intentId: intent?.id ?? null,
      feeUsdcMicro: intent?.feeUsdcMicro ?? 0n,
    });
  }
  return { tradeRows, transferRows };
}

// The swap we built for this person, when this is it. We checked its message before sending, so
// its fee is exactly what was paid.
async function intentOf(tx: Transaction, signature: string, userId: string) {
  const [intent] = await tx
    .select({ id: swapIntents.id, feeUsdcMicro: swapIntents.feeUsdcMicro })
    .from(swapIntents)
    .where(and(eq(swapIntents.signature, signature), eq(swapIntents.userId, userId)));
  return intent;
}

// USDC counts one to one. Otherwise the token that was sold decides, then the one that was bought,
// so both halves of a swap always get the same value.
async function worthOfTrade(
  { side, token, quote }: Trade,
  worth: (asset: Asset) => Promise<bigint | null>,
): Promise<bigint | null> {
  if (quote.mint === USDC.mint) {
    return quote.amountRaw;
  }
  const [sold, bought] = side === "sell" ? [token, quote] : [quote, token];
  return (await worth(sold)) ?? (await worth(bought));
}
