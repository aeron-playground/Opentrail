import { type Database, trades, transfers } from "@repo/db";
import { USDC } from "@repo/solana";
import { sql } from "drizzle-orm";

/**
 * What someone should hold after all their trades and transfers up to and including `slot`, per
 * mint and without zeros. Below zero, more left the wallet than the ledger saw arrive.
 */
export async function ledgerHoldings(
  db: Database,
  userId: string,
  slot: bigint,
): Promise<Map<string, bigint>> {
  // A swap between two other tokens has a row for each, so only USDC is counted as the other side.
  const rows = await db.execute<{ mint: string; amount: string }>(sql`
    select mint, sum(amount)::text as amount from (
      select ${trades.tokenMint} as mint,
        case ${trades.side} when 'buy' then ${trades.tokenAmountRaw} else -${trades.tokenAmountRaw} end as amount
      from ${trades} where ${trades.userId} = ${userId} and ${trades.slot} <= ${slot}
      union all
      select ${trades.quoteMint},
        case ${trades.side} when 'buy' then -${trades.quoteAmountRaw} else ${trades.quoteAmountRaw} end
      from ${trades} where ${trades.userId} = ${userId} and ${trades.slot} <= ${slot}
        and ${trades.quoteMint} = ${USDC.mint}
      union all
      select ${transfers.mint},
        case ${transfers.direction} when 'in' then ${transfers.amountRaw} else -${transfers.amountRaw} end
      from ${transfers} where ${transfers.userId} = ${userId} and ${transfers.slot} <= ${slot}
    ) as moves
    group by mint having sum(amount) <> 0`);
  return new Map(rows.map(({ mint, amount }) => [mint, BigInt(amount)]));
}
