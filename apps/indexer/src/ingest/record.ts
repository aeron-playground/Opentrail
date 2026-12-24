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
import { SOL, USDC } from "@repo/solana";
import { and, eq, inArray, sql } from "drizzle-orm";
import { rebuildPosition } from "../ledger/positions";
import { priceAt } from "../ledger/price-at";
import { classify, type Movement, type Worth } from "./classify";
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
  // Everything a transaction means is saved at once, so any row of it means all of them are there.
  if (await isRecorded(tx, normalized.signature, user.id)) {
    return { trades: 0, transfers: 0, gaps: [] };
  }
  const worth = await worthAtTheTime(tx, normalized, user.walletAddress);
  const intent = await intentOf(tx, normalized.signature, user.id);
  // We built this one, so we know it's a trade: a wrong price must not turn it into something else.
  const movements = classify(normalized, user.walletAddress, intent ? undefined : worth);
  const { tradeRows, transferRows } = rowsOf(normalized, user, movements, worth, intent);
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

// Each price is read once, so both halves of a swap always count with the same one.
async function worthAtTheTime(
  tx: Transaction,
  { tokenDeltas, blockTime }: NormalizedTx,
  wallet: string,
): Promise<Worth> {
  const moved = tokenDeltas.filter(({ owner }) => owner === wallet).map(({ mint }) => mint);
  const prices = new Map<string, string | null>();
  for (const mint of new Set([SOL.mint, ...moved])) {
    prices.set(mint, await priceAt(tx, mint, blockTime));
  }
  return ({ mint, decimals, amountRaw }) => {
    const price = prices.get(mint) ?? null;
    return price === null ? null : marketValue(amountRaw, decimals, price);
  };
}

function rowsOf(
  { signature, slot, indexInBlock, blockTime }: NormalizedTx,
  { id: userId, walletAddress }: OurUser,
  movements: Movement[],
  worth: Worth,
  intent: Intent | undefined,
): { tradeRows: NewTrade[]; transferRows: NewTransfer[] } {
  const row = { userId, walletAddress, signature, slot, indexInBlock, blockTime };
  const tradeRows: NewTrade[] = [];
  const transferRows: NewTransfer[] = [];
  const addTransfer = ({ direction, kind, asset, counterparty }: Omit<Transfer, "type">) =>
    transferRows.push({
      ...row,
      direction,
      kind,
      mint: asset.mint,
      amountRaw: asset.amountRaw,
      counterparty,
      usdValueMicro: worth(asset),
    });

  for (const movement of movements) {
    if (movement.type === "transfer") {
      addTransfer(movement);
      continue;
    }
    const { side, token, quote } = movement;
    const value = worthOfTrade(movement, worth);
    if (value === null) {
      // No price for either token: it moved, but we can't say what it cost.
      const direction = side === "buy" ? "in" : "out";
      addTransfer({ direction, kind: "other", asset: token, counterparty: null });
      continue;
    }
    tradeRows.push({
      ...row,
      side,
      tokenMint: token.mint,
      tokenAmountRaw: token.amountRaw,
      quoteMint: quote.mint,
      quoteAmountRaw: quote.amountRaw,
      usdValueMicro: value,
      valuation: quote.mint === USDC.mint ? "exact" : "estimated",
      source: intent ? "app" : "external",
      intentId: intent?.id ?? null,
      feeUsdcMicro: intent?.feeUsdcMicro ?? 0n,
    });
  }
  return { tradeRows, transferRows };
}

type Intent = { id: string; feeUsdcMicro: bigint };

// The swap we built for this person, when this is it. We checked its message before sending, so
// its fee is exactly what was paid.
async function intentOf(
  tx: Transaction,
  signature: string,
  userId: string,
): Promise<Intent | undefined> {
  const [intent] = await tx
    .select({ id: swapIntents.id, feeUsdcMicro: swapIntents.feeUsdcMicro })
    .from(swapIntents)
    .where(and(eq(swapIntents.signature, signature), eq(swapIntents.userId, userId)));
  return intent;
}

// USDC counts one to one. Otherwise the token that was sold decides, then the one that was bought.
function worthOfTrade({ side, token, quote }: Trade, worth: Worth): bigint | null {
  if (quote.mint === USDC.mint) {
    return quote.amountRaw;
  }
  const [sold, bought] = side === "sell" ? [token, quote] : [quote, token];
  return worth(sold) ?? worth(bought);
}
