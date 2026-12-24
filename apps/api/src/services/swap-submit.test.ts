import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { type DbHandle, type NewSwapIntent, type SwapIntent, swapIntents, users } from "@repo/db";
import { createTestDb } from "@repo/db/testing";
import { AppError } from "@repo/server";
import { SWAP_FAILURE_MESSAGES } from "@repo/shared";
import { SOL, USDC } from "@repo/solana";
import { type SignedTrade, signedTrade } from "../testing";
import { createSwapSubmit, type SwapSubmit } from "./swap-submit";

// The real time: the database looks at its own clock too.
const NOW = new Date();
const NOWHERE = "0192b6f0-7c1e-7a3b-9d7e-3f5c1a2b4d6e";

let handle: DbHandle;
let trade: SignedTrade;
let maya: string;
let sam: string;
let followed: { intent: SwapIntent; signed: string | null }[];
let submits: SwapSubmit;

beforeAll(async () => {
  handle = await createTestDb("api");
  trade = await signedTrade();
});

afterAll(async () => {
  await handle.close();
});

beforeEach(async () => {
  await handle.db.delete(swapIntents);
  await handle.db.delete(users);
  const saved = await handle.db
    .insert(users)
    .values([
      { privyDid: "did:privy:maya", walletAddress: trade.wallet, username: "maya" },
      { privyDid: "did:privy:sam", walletAddress: SOL.mint, username: "sam" },
    ])
    .returning();
  maya = saved.find(({ username }) => username === "maya")?.id ?? "";
  sam = saved.find(({ username }) => username === "sam")?.id ?? "";
  followed = [];
  submits = createSwapSubmit({
    db: handle.db,
    sender: { follow: (intent, signed) => void followed.push({ intent, signed }) },
    now: () => NOW,
  });
});

// A quote made for Maya that is good for another minute, unless told otherwise.
async function quoted(overrides: Partial<NewSwapIntent> = {}): Promise<string> {
  const [intent] = await handle.db
    .insert(swapIntents)
    .values({
      userId: maya,
      side: "buy",
      inputMint: USDC.mint,
      outputMint: SOL.mint,
      inAmountRaw: 25_000_000n,
      expectedOutRaw: 100n,
      minOutRaw: 99n,
      provider: "jupiter",
      messageHash: trade.messageHash,
      lastValidBlockHeight: 1_000n,
      expiresAt: new Date(NOW.getTime() + 60_000),
      ...overrides,
    })
    .returning();
  if (!intent) throw new Error("insert returned no row");
  return intent.id;
}

const submit = (id: string, overrides: Partial<Parameters<SwapSubmit["submit"]>[0]> = {}) =>
  submits.submit({
    userId: maya,
    wallet: trade.wallet,
    id,
    transaction: trade.signed,
    ...overrides,
  });
const row = async () => (await handle.db.select().from(swapIntents))[0];
const refusal = (promise: Promise<unknown>) =>
  promise.then(
    () => "accepted",
    (error: unknown) => (error instanceof AppError ? error.code : String(error)),
  );

describe("submit", () => {
  test("marks the trade as submitted, then hands it to the sender", async () => {
    const id = await quoted();
    expect(await submit(id)).toEqual({
      id,
      status: "submitted",
      signature: trade.signature,
      reason: null,
      message: null,
    });
    const saved = await row();
    expect(saved).toMatchObject({ status: "submitted", signature: trade.signature });
    expect(saved?.submittedAt).toEqual(NOW);
    expect(followed).toEqual([{ intent: saved as SwapIntent, signed: trade.signed }]);
  });

  test("two submits at once send one trade", async () => {
    const id = await quoted();
    const answers = await Promise.all([submit(id), submit(id), submit(id)]);
    expect(answers.map(({ status }) => status)).toEqual(["submitted", "submitted", "submitted"]);
    expect(answers.map(({ signature }) => signature)).toEqual(Array(3).fill(trade.signature));
    expect(followed).toHaveLength(1);
  });

  test.each(["submitted", "confirmed", "failed", "expired"] as const)(
    "answers with where a trade stands when it's already %s, even after the quote's time",
    async (status) => {
      const id = await quoted({ status, signature: "earlier", expiresAt: new Date(0) });
      expect(await submit(id)).toMatchObject({ id, status, signature: "earlier" });
      expect(followed).toEqual([]);
    },
  );

  test("refuses a quote at the moment it expires", async () => {
    const id = await quoted({ expiresAt: NOW });
    expect(await refusal(submit(id))).toBe("QUOTE_EXPIRED");
    expect(await row()).toMatchObject({ status: "built", signature: null });
    expect(followed).toEqual([]);
  });

  test("refuses a quote that expired while the server waited, and sends nothing", async () => {
    const expiresAt = new Date(NOW.getTime() - 1_000);
    const waited = createSwapSubmit({
      db: handle.db,
      sender: { follow: (intent, signed) => void followed.push({ intent, signed }) },
      // What the server's own first look said, before the wait.
      now: () => new Date(expiresAt.getTime() - 1),
    });
    const id = await quoted({ expiresAt });
    const request = { userId: maya, wallet: trade.wallet, id, transaction: trade.signed };
    expect(await refusal(waited.submit(request))).toBe("QUOTE_EXPIRED");
    expect(await row()).toMatchObject({ status: "built", signature: null });
    expect(followed).toEqual([]);
  });

  test.each<[string, () => Promise<{ transaction?: string; wallet?: string }>]>([
    ["isn't signed", async () => ({ transaction: trade.unsigned })],
    ["is someone else's trade", async () => ({ transaction: (await signedTrade()).signed })],
    ["is signed by another wallet than the account's", async () => ({ wallet: SOL.mint })],
    ["can't be read", async () => ({ transaction: "not a transaction" })],
  ])("refuses a transaction that %s, and keeps the quote usable", async (_, change) => {
    const id = await quoted();
    expect(await refusal(submit(id, await change()))).toBe("TX_TAMPERED");
    expect(followed).toEqual([]);
    expect((await submit(id)).status).toBe("submitted");
  });

  // Our decoder reads base64 with padding it doesn't need; Solana's servers may not.
  test("sends a transaction in its exact form, however loosely it was written", async () => {
    const id = await quoted();
    expect((await submit(id, { transaction: `${trade.signed}=` })).status).toBe("submitted");
    expect(followed[0]?.signed).toBe(trade.signed);
  });

  test("refuses the same transaction for a second quote: Solana would run it only once", async () => {
    const first = await quoted();
    const second = await quoted();
    await submit(first);
    expect(await refusal(submit(second))).toBe("QUOTE_EXPIRED");
    expect(followed).toHaveLength(1);
  });
});

describe("whose trade it is", () => {
  test.each<[string, () => Promise<{ id: string; userId: string }>]>([
    ["doesn't exist", async () => ({ id: NOWHERE, userId: maya })],
    ["is another person's", async () => ({ id: await quoted(), userId: sam })],
    [
      "isn't a trade",
      async () => ({ id: await quoted({ kind: "withdraw", side: null }), userId: maya }),
    ],
  ])("finds nothing when it %s", async (_, make) => {
    const { id, userId } = await make();
    expect(await refusal(submits.get({ id, userId }))).toBe("NOT_FOUND");
    expect(await refusal(submit(id, { userId }))).toBe("NOT_FOUND");
    expect(followed).toEqual([]);
  });
});

test("get tells how a trade ended", async () => {
  const id = await quoted({ status: "failed", signature: "landed", errorCode: "slippage" });
  expect(await submits.get({ userId: maya, id })).toEqual({
    id,
    status: "failed",
    signature: "landed",
    reason: "slippage",
    message: SWAP_FAILURE_MESSAGES.slippage,
  });
});
