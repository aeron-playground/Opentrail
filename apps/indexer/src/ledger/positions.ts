import { positions, type Transaction, trades, transfers } from "@repo/db";
import { type LedgerEvent, type Step, walk } from "@repo/pnl";
import { and, eq, sql } from "drizzle-orm";

// One row of the ledger as the profit and loss maths sees it.
type LedgerRow = LedgerEvent & {
  blockTime: Date;
  // Trades only.
  trade?: { id: string; realizedPnlMicro: bigint | null };
};

export type RebuildResult = {
  // False when everything was right already, and nothing was written.
  changed: boolean;
  // Signatures of transactions that spent tokens the ledger never saw arrive.
  gaps: string[];
};

/**
 * Works out one position from all its trades and transfers, and saves it with the result of every
 * sale. It never adds up step by step, so a transaction that shows up late needs no special care.
 * Lock the user's row first when others may write at the same time.
 */
export async function rebuildPosition(
  tx: Transaction,
  userId: string,
  mint: string,
): Promise<RebuildResult> {
  const { steps, position } = walk(await readLedger(tx, userId, mint));
  const last = steps.at(-1);
  if (!last) {
    const removed = await tx
      .delete(positions)
      .where(and(eq(positions.userId, userId), eq(positions.tokenMint, mint)))
      .returning({ mint: positions.tokenMint });
    return { changed: removed.length > 0, gaps: [] };
  }
  const salesChanged = await saveResults(tx, steps);
  const values = {
    quantityRaw: position.quantity,
    costBasisMicro: position.costBasis,
    realizedPnlMicro: position.realized,
    firstAcquiredAt: heldSince(steps, last),
    lastTradeAt: steps.findLast(({ event }) => event.trade)?.event.blockTime ?? null,
  };
  const saved = await tx
    .insert(positions)
    .values({ userId, tokenMint: mint, ...values })
    .onConflictDoUpdate({
      target: [positions.userId, positions.tokenMint],
      set: { ...values, updatedAt: new Date() },
      // A position that is right already keeps its time.
      setWhere: sql`(${positions.quantityRaw}, ${positions.costBasisMicro}, ${positions.realizedPnlMicro}, ${positions.firstAcquiredAt}, ${positions.lastTradeAt})
        is distinct from (excluded.quantity_raw, excluded.cost_basis_micro, excluded.realized_pnl_micro, excluded.first_acquired_at, excluded.last_trade_at)`,
    })
    .returning({ mint: positions.tokenMint });
  return {
    changed: saved.length > 0 || salesChanged,
    gaps: steps.filter(({ missing }) => missing > 0n).map(({ event }) => event.signature),
  };
}

async function readLedger(tx: Transaction, userId: string, mint: string): Promise<LedgerRow[]> {
  const tradeRows = await tx
    .select({
      ...place(trades),
      id: trades.id,
      side: trades.side,
      amount: trades.tokenAmountRaw,
      value: trades.usdValueMicro,
      realizedPnlMicro: trades.realizedPnlMicro,
    })
    .from(trades)
    .where(and(eq(trades.userId, userId), eq(trades.tokenMint, mint)));
  const transferRows = await tx
    .select({
      ...place(transfers),
      direction: transfers.direction,
      amount: transfers.amountRaw,
      value: transfers.usdValueMicro,
    })
    .from(transfers)
    .where(and(eq(transfers.userId, userId), eq(transfers.mint, mint)));
  return [
    ...tradeRows.map((row): LedgerRow => {
      const event = {
        ...placeOf(row),
        quantity: row.amount,
        trade: { id: row.id, realizedPnlMicro: row.realizedPnlMicro },
      };
      return row.side === "buy"
        ? { ...event, kind: "buy", cost: row.value }
        : { ...event, kind: "sell", proceeds: row.value };
    }),
    ...transferRows.map((row): LedgerRow => {
      const event = { ...placeOf(row), quantity: row.amount };
      return row.direction === "in"
        ? { ...event, kind: "transfer_in", value: row.value }
        : { ...event, kind: "transfer_out" };
    }),
  ];
}

// Only what the maths needs: a busy wallet has thousands of rows.
const place = (table: typeof trades | typeof transfers) => ({
  signature: table.signature,
  slot: table.slot,
  indexInBlock: table.indexInBlock,
  blockTime: table.blockTime,
});

type Placed = { signature: string; slot: bigint; indexInBlock: number | null; blockTime: Date };

const placeOf = ({ signature, slot, indexInBlock, blockTime }: Placed) => ({
  signature,
  slot: Number(slot),
  ...(indexInBlock === null ? {} : { indexInBlock }),
  blockTime,
});

// An older transaction that shows up late can change the result of every sale after it, so they
// are all written at once: one by one takes seconds for a busy wallet.
async function saveResults(tx: Transaction, steps: Step<LedgerRow>[]): Promise<boolean> {
  const changed = steps.flatMap(({ event, before, after }) => {
    const result = after.realized - before.realized;
    const isNew = event.kind === "sell" && event.trade && event.trade.realizedPnlMicro !== result;
    // As strings: JSON has no bigint.
    return isNew ? [{ id: event.trade?.id, result: result.toString() }] : [];
  });
  if (changed.length > 0) {
    await tx.execute(sql`
      update ${trades} set realized_pnl_micro = changed.result
      from jsonb_to_recordset(${JSON.stringify(changed)}::jsonb) as changed(id uuid, result bigint)
      where ${trades.id} = changed.id`);
  }
  return changed.length > 0;
}

// When the tokens held now, or held last, started coming in.
function heldSince(steps: Step<LedgerRow>[], last: Step<LedgerRow>): Date {
  const start = steps.findLast(({ before }) => before.quantity === 0n) ?? last;
  return start.event.blockTime;
}
