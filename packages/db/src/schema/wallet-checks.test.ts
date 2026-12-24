import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import type { DbHandle } from "../client";
import { postgresErrorCode, UNIQUE_VIOLATION } from "../errors";
import { createTestDb } from "../testing";
import { users } from "./users";
import { type NewWalletCheck, walletChecks } from "./wallet-checks";

const CHECK_VIOLATION = "23514";
const FOREIGN_KEY_VIOLATION = "23503";
const NOW = new Date("2026-12-25T10:00:00.000Z");

let handle: DbHandle;
let userId: string;

beforeAll(async () => {
  handle = await createTestDb();
});

afterAll(async () => {
  await handle.close();
});

beforeEach(async () => {
  await handle.db.delete(walletChecks);
  await handle.db.delete(users);
  const [user] = await handle.db
    .insert(users)
    .values({ privyDid: "did:privy:maya", walletAddress: "made-up-wallet", username: "maya" })
    .returning();
  if (!user) throw new Error("insert returned no row");
  userId = user.id;
});

const check = (overrides: Partial<NewWalletCheck> = {}): NewWalletCheck => ({
  userId,
  checkedAt: NOW,
  nextCheckAt: NOW,
  ...overrides,
});

async function insertError(values: NewWalletCheck): Promise<string | undefined> {
  try {
    await handle.db.insert(walletChecks).values(values);
    return undefined;
  } catch (error) {
    return postgresErrorCode(error);
  }
}

describe("wallet_checks", () => {
  test("a wallet that was never right has no slot and no time it went wrong", async () => {
    const [row] = await handle.db.insert(walletChecks).values(check()).returning();
    expect(row).toEqual({
      userId,
      checkedAt: NOW,
      nextCheckAt: NOW,
      completeToSlot: null,
      differsSince: null,
    });
  });

  test("keeps slots above what a JS number can hold", async () => {
    const completeToSlot = 2n ** 53n + 1n;
    const [row] = await handle.db
      .insert(walletChecks)
      .values(check({ completeToSlot }))
      .returning();
    expect(row?.completeToSlot).toBe(completeToSlot);
  });

  test("a user has one row", async () => {
    await handle.db.insert(walletChecks).values(check());
    expect(await insertError(check())).toBe(UNIQUE_VIOLATION);
  });

  test("refuses a negative slot", async () => {
    expect(await insertError(check({ completeToSlot: -1n }))).toBe(CHECK_VIOLATION);
  });

  test("belongs to a user", async () => {
    expect(await insertError(check({ userId: Bun.randomUUIDv7() }))).toBe(FOREIGN_KEY_VIOLATION);
  });

  test("finds the wallets that are due by an index", async () => {
    const [index] = await handle.db.execute<{ indexdef: string }>(sql`
      select indexdef from pg_indexes where indexname = 'wallet_checks_next_check_idx'
    `);
    expect(index?.indexdef).toContain("(next_check_at)");
  });
});
