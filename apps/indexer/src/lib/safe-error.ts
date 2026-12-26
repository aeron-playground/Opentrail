import { DrizzleQueryError } from "drizzle-orm";

/**
 * An error that's safe to log. A failed query lists every value it had, wallets and amounts too;
 * what Postgres said about it is enough.
 */
export function withoutValues(error: unknown): unknown {
  return error instanceof DrizzleQueryError ? (error.cause ?? new Error("A query failed")) : error;
}
