// Writer: indexer.
import { sql } from "drizzle-orm";
import { bigint, check, index, pgTable, timestamp, uuid } from "drizzle-orm/pg-core";
import { users } from "./users";

// When each user's wallet was last compared with the chain, and what came out. Messages about
// transactions can get lost, so a job looks for wallets where the ledger and the chain differ.
export const walletChecks = pgTable(
  "wallet_checks",
  {
    userId: uuid("user_id")
      .primaryKey()
      .references(() => users.id),
    checkedAt: timestamp("checked_at", { withTimezone: true }).notNull(),
    nextCheckAt: timestamp("next_check_at", { withTimezone: true }).notNull(),
    // Up to this slot the two were equal, so nothing before it can be missing.
    completeToSlot: bigint("complete_to_slot", { mode: "bigint" }),
    // Empty while they are equal.
    differsSince: timestamp("differs_since", { withTimezone: true }),
  },
  (table) => [
    index("wallet_checks_next_check_idx").on(table.nextCheckAt),
    check("wallet_checks_slot_check", sql`${table.completeToSlot} >= 0`),
  ],
);

export type WalletCheck = typeof walletChecks.$inferSelect;
export type NewWalletCheck = typeof walletChecks.$inferInsert;
