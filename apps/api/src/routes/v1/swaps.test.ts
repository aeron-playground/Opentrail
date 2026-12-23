import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { type DbHandle, users } from "@repo/db";
import { createTestDb } from "@repo/db/testing";
import { AppError } from "@repo/server";
import { ERRORS, type ErrorCode } from "@repo/shared";
import { USDC } from "@repo/solana";
import { type AppDeps, createApp } from "../../app";
import { createFakePrivy, type FakePrivy, fakeSolanaAddress } from "../../providers/privy/fake";
import type { SwapStatusView } from "../../services/swap-status";
import type { SwapSubmit } from "../../services/swap-submit";
import type { Quote, QuoteRequest, SwapService } from "../../services/swaps";
import { createUserService } from "../../services/users";
import { capturedLogger, testAppDeps } from "../../testing";

const TOKEN = fakeSolanaAddress();

let database: DbHandle;
let privy: FakePrivy;
let asked: QuoteRequest[];
let answer: (request: QuoteRequest) => Promise<Quote>;
let submitted: Parameters<SwapSubmit["submit"]>[0][];
let read: Parameters<SwapSubmit["get"]>[0][];
let standing: () => Promise<SwapStatusView>;

const TRADE_ID = "0192b6f0-7c1e-7a3b-9d7e-3f5c1a2b4d6e";
const SUBMITTED: SwapStatusView = {
  id: TRADE_ID,
  status: "submitted",
  signature: "made-up-signature",
  reason: null,
  message: null,
};

beforeAll(async () => {
  database = await createTestDb("api");
});

afterAll(async () => {
  await database.close();
});

beforeEach(async () => {
  await database.db.delete(users);
  privy = createFakePrivy();
  asked = [];
  submitted = [];
  read = [];
  standing = async () => SUBMITTED;
  answer = async (request) => ({
    id: "0192b6f0-7c1e-7a3b-9d7e-3f5c1a2b4d6e",
    side: request.side,
    mint: request.mint,
    inputMint: USDC.mint,
    outputMint: request.mint,
    inAmountRaw: request.amountRaw,
    expectedOutRaw: 123_456_789_012_345_678_901n,
    minOutRaw: 123_000_000_000_000_000_000n,
    feeBps: 10,
    feeUsdcMicro: 25_000n,
    slippageBps: request.slippageBps,
    priceImpactBps: 3,
    routeLabel: "Made-up pool",
    providerFeeBps: 0,
    networkFeeLamports: 58_095n,
    accountRentLamports: 754_475n,
    transaction: "AQID",
    expiresAt: new Date("2026-10-02T09:00:20.000Z"),
  });
});

function testApp(overrides: Partial<AppDeps> = {}) {
  const { logger } = capturedLogger();
  const swaps: SwapService = {
    quote: (request) => {
      asked.push(request);
      return answer(request);
    },
  };
  const submits: SwapSubmit = {
    submit: (request) => {
      submitted.push(request);
      return standing();
    },
    get: (request) => {
      read.push(request);
      return standing();
    },
  };
  return createApp(
    testAppDeps({
      logger,
      privy,
      users: createUserService({ db: database.db, privy, logger }),
      swaps,
      submits,
      ...overrides,
    }),
  );
}

const postQuote = (body: unknown, token?: string) =>
  testApp().request("/v1/swaps/quote", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
    },
    body: JSON.stringify(body),
  });

const BUY = { side: "buy", mint: TOKEN, amountRaw: "25000000" };

async function expectError(response: Response, status: number, code: ErrorCode) {
  expect(response.status).toBe(status);
  const body = (await response.json()) as { error: { code: string; message: string } };
  expect(body.error).toMatchObject({ code, message: ERRORS[code].message });
}

describe("POST /v1/swaps/quote", () => {
  test("quotes for the signed-in wallet, with the default slippage, amounts as strings", async () => {
    const person = privy.signIn();
    const response = await postQuote(BUY, person.token);

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(asked).toEqual([
      expect.objectContaining({
        wallet: person.wallet,
        side: "buy",
        mint: TOKEN,
        amountRaw: 25_000_000n,
        slippageBps: 50,
        acceptHighImpact: false,
      }),
    ]);
    expect(await response.json()).toMatchObject({
      inAmountRaw: "25000000",
      expectedOutRaw: "123456789012345678901",
      minOutRaw: "123000000000000000000",
      feeUsdcMicro: "25000",
      networkFeeLamports: "58095",
      accountRentLamports: "754475",
      expiresAt: "2026-10-02T09:00:20.000Z",
    });
  });

  test("ignores a wallet sent in the request: the wallet comes from the sign-in", async () => {
    const person = privy.signIn();
    const response = await postQuote({ ...BUY, wallet: fakeSolanaAddress() }, person.token);
    expect(response.status).toBe(200);
    expect(asked[0]?.wallet).toBe(person.wallet ?? "");
  });

  test("passes a sell with its own slippage and the second confirmation", async () => {
    const person = privy.signIn();
    await postQuote(
      { side: "sell", mint: TOKEN, amountRaw: "1", slippageBps: 300, acceptHighImpact: true },
      person.token,
    );
    expect(asked[0]).toMatchObject({
      side: "sell",
      amountRaw: 1n,
      slippageBps: 300,
      acceptHighImpact: true,
    });
  });

  test("refuses a request without a sign-in, before quoting", async () => {
    await expectError(await postQuote(BUY), 401, "UNAUTHORIZED");
    expect(asked).toEqual([]);
  });

  test.each<[string, Record<string, unknown>]>([
    ["an unknown side", { side: "short" }],
    ["a mint that isn't an address", { mint: "0x52908400098527886E0F7030069857D2E4169EE7" }],
    ["an amount of zero", { amountRaw: "0" }],
    ["an amount with a leading zero", { amountRaw: "025000000" }],
    ["a fractional amount", { amountRaw: "25.5" }],
    ["a negative amount", { amountRaw: "-25000000" }],
    ["an amount as a number", { amountRaw: 25_000_000 }],
    ["an amount of 41 digits", { amountRaw: "1".repeat(41) }],
    ["slippage under 10 bps", { slippageBps: 9 }],
    ["slippage over 300 bps", { slippageBps: 301 }],
    ["fractional slippage", { slippageBps: 50.5 }],
  ])("refuses %s, before quoting", async (_, change) => {
    const person = privy.signIn();
    await expectError(
      await postQuote({ ...BUY, ...change }, person.token),
      400,
      "VALIDATION_FAILED",
    );
    expect(asked).toEqual([]);
  });

  test("refuses a person's quote past 30 in a minute, before quoting", async () => {
    const person = privy.signIn();
    const app = testApp();
    const quote = () =>
      app.request("/v1/swaps/quote", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${person.token}` },
        body: JSON.stringify(BUY),
      });
    for (let n = 0; n < 30; n += 1) {
      expect((await quote()).status).toBe(200);
    }
    const refused = await quote();
    await expectError(refused, 429, "RATE_LIMITED");
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(asked).toHaveLength(30);
  });

  test.each<[ErrorCode, number]>([
    ["INSUFFICIENT_BALANCE", 400],
    ["PRICE_IMPACT_TOO_HIGH", 400],
    ["QUOTE_UNAVAILABLE", 502],
    ["QUOTE_BUSY", 503],
    ["FEATURE_DISABLED", 503],
  ])("answers the service's %s with status %i", async (code, status) => {
    answer = () => Promise.reject(new AppError(code));
    const person = privy.signIn();
    await expectError(await postQuote(BUY, person.token), status, code);
  });
});

const call = (method: "GET" | "POST", path: string, token?: string, body?: unknown) =>
  testApp().request(`/v1/swaps/${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

describe("POST /v1/swaps/{id}/submit", () => {
  // Its price lives 20 seconds, so a pause is complete soon after; until then nobody is cut off.
  test("takes a trade that was quoted before trading was paused", async () => {
    const person = privy.signIn();
    const response = await testApp({ tradingEnabled: false }).request(
      `/v1/swaps/${TRADE_ID}/submit`,
      {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${person.token}` },
        body: JSON.stringify({ transaction: "AQID" }),
      },
    );
    expect(response.status).toBe(200);
    expect(submitted).toHaveLength(1);
  });

  test("submits for the signed-in person, whatever wallet the request names", async () => {
    const person = privy.signIn();
    const response = await call("POST", `${TRADE_ID}/submit`, person.token, {
      transaction: "AQID",
      wallet: fakeSolanaAddress(),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual(SUBMITTED);
    expect(submitted).toEqual([
      {
        userId: expect.any(String),
        wallet: person.wallet ?? "",
        id: TRADE_ID,
        transaction: "AQID",
      },
    ]);
  });

  test("refuses a request without a sign-in", async () => {
    const response = await call("POST", `${TRADE_ID}/submit`, undefined, { transaction: "AQID" });
    await expectError(response, 401, "UNAUTHORIZED");
    expect(submitted).toEqual([]);
  });

  test.each<[string, string, unknown]>([
    ["an id that isn't one", "mine/submit", { transaction: "AQID" }],
    ["no transaction", `${TRADE_ID}/submit`, {}],
    ["an empty transaction", `${TRADE_ID}/submit`, { transaction: "" }],
  ])("refuses %s", async (_, path, body) => {
    const person = privy.signIn();
    await expectError(await call("POST", path, person.token, body), 400, "VALIDATION_FAILED");
    expect(submitted).toEqual([]);
  });

  test("refuses a person's submit past 10 in a minute, whichever trades they're for", async () => {
    const person = privy.signIn();
    const app = testApp();
    const submit = () =>
      app.request(`/v1/swaps/${Bun.randomUUIDv7()}/submit`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${person.token}` },
        body: JSON.stringify({ transaction: "AQID" }),
      });
    for (let n = 0; n < 10; n += 1) {
      expect((await submit()).status).toBe(200);
    }
    await expectError(await submit(), 429, "RATE_LIMITED");
    expect(submitted).toHaveLength(10);
  });

  test.each<[ErrorCode, number]>([
    ["NOT_FOUND", 404],
    ["QUOTE_EXPIRED", 409],
    ["TX_TAMPERED", 400],
  ])("answers the service's %s with status %i", async (code, status) => {
    standing = () => Promise.reject(new AppError(code));
    const person = privy.signIn();
    const response = await call("POST", `${TRADE_ID}/submit`, person.token, {
      transaction: "AQID",
    });
    await expectError(response, status, code);
  });
});

describe("GET /v1/swaps/{id}", () => {
  test("tells the signed-in person where their trade stands", async () => {
    standing = async () => ({
      ...SUBMITTED,
      status: "failed",
      reason: "slippage",
      message: "Moved",
    });
    const person = privy.signIn();
    const response = await call("GET", TRADE_ID, person.token);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({ status: "failed", reason: "slippage" });
    expect(read).toEqual([{ userId: expect.any(String), id: TRADE_ID }]);
  });

  test("refuses a request without a sign-in, and an id that isn't one", async () => {
    await expectError(await call("GET", TRADE_ID), 401, "UNAUTHORIZED");
    const person = privy.signIn();
    await expectError(await call("GET", "mine", person.token), 400, "VALIDATION_FAILED");
    expect(read).toEqual([]);
  });
});
