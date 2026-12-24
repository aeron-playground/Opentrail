// Writer: indexer.
import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  index,
  integer,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { SWAP_SIDES, swapIntents } from "./swap-intents";
import { users } from "./users";

// Exact: dollars changed hands. Estimated: two other tokens did, valued at our price at the time.
export const TRADE_VALUATIONS = ["exact", "estimated"] as const;
export type TradeValuation = (typeof TRADE_VALUATIONS)[number];

// External: made with the same wallet, outside the app.
export const TRADE_SOURCES = ["app", "external"] as const;
export type TradeSource = (typeof TRADE_SOURCES)[number];

const quoted = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(", "));
// Raw token units, up to 40 digits, so no amount ever loses a digit.
const rawAmount = (name: string) => numeric(name, { precision: 40, scale: 0, mode: "bigint" });

// Buys and sells as they happened on the chain, in the app or outside it. A swap between two
// tokens, without USDC, makes two rows: a sale of one and a buy of the other.
export const trades = pgTable(
  "trades",
  {
    id: uuid("id")
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    walletAddress: text("wallet_address").notNull(),
    signature: text("signature").notNull(),
    slot: bigint("slot", { mode: "bigint" }).notNull(),
    // The transaction's place in its block, where the source says it.
    indexInBlock: integer("index_in_block"),
    blockTime: timestamp("block_time", { withTimezone: true }).notNull(),
    side: text("side", { enum: SWAP_SIDES }).notNull(),
    // Native SOL is stored under the wSOL mint, like every other table.
    tokenMint: text("token_mint").notNull(),
    tokenAmountRaw: rawAmount("token_amount_raw").notNull(),
    // What was paid or received: USDC for every trade in the app.
    quoteMint: text("quote_mint").notNull(),
    quoteAmountRaw: rawAmount("quote_amount_raw").notNull(),
    // For a buy, everything paid, fee included; for a sell, what came in after the fee.
    usdValueMicro: bigint("usd_value_micro", { mode: "bigint" }).notNull(),
    // As SQL: the migration tool can't write a bigint default into its JSON snapshot.
    feeUsdcMicro: bigint("fee_usdc_micro", { mode: "bigint" }).notNull().default(sql`0`),
    valuation: text("valuation", { enum: TRADE_VALUATIONS }).notNull(),
    source: text("source", { enum: TRADE_SOURCES }).notNull(),
    // The swap we built, for trades made in the app.
    intentId: uuid("intent_id").references(() => swapIntents.id),
    // Sells only. It changes when an older transaction shows up late.
    realizedPnlMicro: bigint("realized_pnl_micro", { mode: "bigint" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // A transaction processed twice still makes one row.
    unique("trades_signature_user_token_unique").on(table.signature, table.userId, table.tokenMint),
    index("trades_user_token_slot_idx").on(table.userId, table.tokenMint, table.slot),
    index("trades_user_time_idx").on(table.userId, table.blockTime.desc()),
    index("trades_token_time_idx").on(table.tokenMint, table.blockTime.desc()),
    check("trades_side_check", sql`${table.side} in (${quoted(SWAP_SIDES)})`),
    check("trades_valuation_check", sql`${table.valuation} in (${quoted(TRADE_VALUATIONS)})`),
    check("trades_source_check", sql`${table.source} in (${quoted(TRADE_SOURCES)})`),
    check("trades_amounts_check", sql`${table.tokenAmountRaw} > 0 and ${table.quoteAmountRaw} > 0`),
    check("trades_value_check", sql`${table.usdValueMicro} >= 0 and ${table.feeUsdcMicro} >= 0`),
    check("trades_index_in_block_check", sql`${table.indexInBlock} >= 0`),
    check(
      "trades_realized_check",
      sql`${table.side} = 'sell' or ${table.realizedPnlMicro} is null`,
    ),
  ],
);

export type Trade = typeof trades.$inferSelect;
export type NewTrade = typeof trades.$inferInsert;
