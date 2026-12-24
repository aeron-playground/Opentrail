import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { DbHandle } from "../client";
import { postgresErrorCode, UNIQUE_VIOLATION } from "../errors";
import { createTestDb } from "../testing";
import { type NewPosition, positions } from "./positions";
import { users } from "./users";

const CHECK_VIOLATION = "23514";
const FOREIGN_KEY_VIOLATION = "23503";

let handle: DbHandle;
let userId: string;

beforeAll(async () => {
  handle = await createTestDb();
});

afterAll(async () => {
  await handle.close();
});

beforeEach(async () => {
  await handle.db.delete(positions);
  await handle.db.delete(users);
  const [user] = await handle.db
    .insert(users)
    .values({ privyDid: "did:privy:maya", walletAddress: "made-up-wallet", username: "maya" })
    .returning();
  if (!user) throw new Error("insert returned no row");
  userId = user.id;
});

function position(overrides: Partial<NewPosition> = {}): NewPosition {
  return {
    userId,
    tokenMint: "made-up-mint",
    quantityRaw: 100_000_000n,
    costBasisMicro: 50_000_000n,
    realizedPnlMicro: 0n,
    firstAcquiredAt: new Date("2026-12-24T10:00:00.000Z"),
    ...overrides,
  };
}

async function insertError(values: NewPosition): Promise<string | undefined> {
  try {
    await handle.db.insert(positions).values(values);
    return undefined;
  } catch (error) {
    return postgresErrorCode(error);
  }
}

describe("positions", () => {
  test("keeps every digit, a loss, and tokens that were never traded", async () => {
    const huge = 10n ** 40n - 1n;
    const [row] = await handle.db
      .insert(positions)
      .values(position({ quantityRaw: huge, realizedPnlMicro: -7n }))
      .returning();

    expect(row).toMatchObject({ quantityRaw: huge, realizedPnlMicro: -7n, lastTradeAt: null });
    expect(row?.updatedAt).toBeInstanceOf(Date);
  });

  test("a user has one position per token", async () => {
    await handle.db.insert(positions).values(position());

    expect(await insertError(position())).toBe(UNIQUE_VIOLATION);
    expect(await insertError(position({ tokenMint: "another" }))).toBeUndefined();
  });

  test("keeps a position that was sold completely, for its result", async () => {
    const sold = position({ quantityRaw: 0n, costBasisMicro: 0n, realizedPnlMicro: 5n });
    expect(await insertError(sold)).toBeUndefined();
  });

  test.each<[string, Partial<NewPosition>]>([
    ["a negative quantity", { quantityRaw: -1n }],
    ["a negative cost", { costBasisMicro: -1n }],
    ["a cost without tokens", { quantityRaw: 0n, costBasisMicro: 1n }],
  ])("refuses %s", async (_, overrides) => {
    expect(await insertError(position(overrides))).toBe(CHECK_VIOLATION);
  });

  test("belongs to a user", async () => {
    expect(await insertError(position({ userId: Bun.randomUUIDv7() }))).toBe(FOREIGN_KEY_VIOLATION);
  });
});
