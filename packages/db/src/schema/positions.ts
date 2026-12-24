// Writer: indexer.
import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { users } from "./users";

// What each user holds of a token, what it cost, and the result of what they sold. Only a cache:
// it's always worked out from every row in trades and transfers. USDC is cash and has no row here.
export const positions = pgTable(
  "positions",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    // Native SOL is stored under the wSOL mint, like every other table.
    tokenMint: text("token_mint").notNull(),
    // In the token's smallest unit; up to 40 digits, so no amount ever loses a digit.
    quantityRaw: numeric("quantity_raw", { precision: 40, scale: 0, mode: "bigint" }).notNull(),
    // What the tokens still held cost, fees included.
    costBasisMicro: bigint("cost_basis_micro", { mode: "bigint" }).notNull(),
    realizedPnlMicro: bigint("realized_pnl_micro", { mode: "bigint" }).notNull(),
    // When the tokens held now started coming in. Selling everything starts it again.
    firstAcquiredAt: timestamp("first_acquired_at", { withTimezone: true }).notNull(),
    // Empty when the token only came and went by transfer.
    lastTradeAt: timestamp("last_trade_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.tokenMint] }),
    check(
      "positions_amounts_check",
      sql`${table.quantityRaw} >= 0 and ${table.costBasisMicro} >= 0`,
    ),
    check("positions_empty_check", sql`${table.quantityRaw} > 0 or ${table.costBasisMicro} = 0`),
  ],
);

export type Position = typeof positions.$inferSelect;
export type NewPosition = typeof positions.$inferInsert;
