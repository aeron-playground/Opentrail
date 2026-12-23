import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import { ApiError, createWebApi } from "../../lib/api";
import { createFakeApi, errorResponse, fakeQuote } from "../../test/fake-api";
import { createFakeAuth } from "../../test/fake-auth";
import { pass } from "../../test/fake-clock";
import { type SendResult, type SendStep, sendTrade } from "./send-trade";

const QUOTE = fakeQuote({ side: "buy", mint: "JUP", amountRaw: "25000000" });
const never = () => new Promise<never>(() => {});
const noConnection = () => Promise.reject(new TypeError("Failed to fetch"));

beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(() => {
  jest.runOnlyPendingTimers();
  jest.useRealTimers();
});

/** Presses Confirm. `result` stays undefined until it's known how the sending went. */
function press(prepare: (api: ReturnType<typeof createFakeApi>) => void = () => {}) {
  const api = createFakeApi();
  prepare(api);
  const auth = createFakeAuth({ status: "signed-in" });
  const stop = new AbortController();
  const steps: SendStep[] = [];
  const asked: string[] = [];
  const state: { result: SendResult | null | undefined } = { result: undefined };
  return {
    api,
    steps,
    asked,
    state,
    stop: () => stop.abort(),
    statusReads: () => api.requests.filter((request) => request.method === "GET").length,
    start(sign: (transaction: string) => Promise<string> = async (tx) => `signed:${tx}`) {
      void sendTrade({
        quote: QUOTE,
        sign: (transaction) => {
          asked.push(transaction);
          return sign(transaction);
        },
        api: createWebApi("http://api.test", auth.getAccessToken, api.fetch),
        onStep: (step) => steps.push(step),
        signal: stop.signal,
      }).then((result) => {
        state.result = result;
      });
      return pass(0);
    },
  };
}

describe("sendTrade", () => {
  test("signs exactly the quote's transaction, and sends what the wallet gave back", async () => {
    const trade = press();
    await trade.start();
    expect(trade.asked).toEqual([QUOTE.transaction]);
    expect(trade.api.submits).toEqual([
      { id: QUOTE.id, transaction: `signed:${QUOTE.transaction}` },
    ]);
    expect(trade.state.result).toMatchObject({ sent: { id: QUOTE.id, status: "submitted" } });
    expect(trade.steps).toEqual(["signing", "sending"]);
  });

  test("nothing is sent when the wallet refuses", async () => {
    const trade = press();
    const refusal = new Error("fake: refused");
    await trade.start(() => Promise.reject(refusal));
    expect(trade.state.result).toEqual({ notSent: { why: "signing", error: refusal } });
    expect(trade.api.submits).toEqual([]);
  });

  test("a wallet that doesn't answer in 20 s didn't sign, and a late signature is dropped", async () => {
    const trade = press();
    let signLate = (_: string) => {};
    await trade.start(
      () =>
        new Promise((resolve) => {
          signLate = resolve;
        }),
    );
    await pass(19_800);
    expect(trade.state.result).toBeUndefined();
    await pass(200);
    expect(trade.state.result).toMatchObject({ notSent: { why: "signing" } });
    signLate("signed:late");
    await pass(30_000);
    expect(trade.api.submits).toEqual([]);
  });

  test("a price that's too old by now means nothing was sent", async () => {
    const trade = press((api) => api.setSubmits(() => errorResponse(409, "QUOTE_EXPIRED")));
    await trade.start();
    expect(trade.state.result).toMatchObject({ notSent: { why: "price_expired" } });
    expect(trade.statusReads()).toBe(0);
  });

  test.each([
    [400, "TX_TAMPERED"],
    [429, "RATE_LIMITED"],
    [409, "WALLET_NOT_READY"],
  ])("a refusal (%d %s) means nothing was sent, in the API's words", async (status, code) => {
    const trade = press((api) => api.setSubmits(() => errorResponse(status, code)));
    await trade.start();
    const error = new ApiError(status, code, `Fake ${code}.`);
    expect(trade.state.result).toEqual({ notSent: { why: "refused", error } });
    expect(trade.statusReads()).toBe(0);
  });

  test.each<[string, number, () => Response | Promise<Response>]>([
    ["the connection drops", 0, noConnection],
    ["no answer comes in 20 s", 20_000, never],
    ["the API breaks", 0, () => errorResponse(500, "INTERNAL")],
    // A proxy between us and the API can refuse the answer after the API took the trade.
    ["something else answers", 0, () => new Response("<h1>Blocked</h1>", { status: 403 })],
  ])(
    "a trade taken while its answer was lost is followed, not made again: %s",
    async (_, waitMs, answer) => {
      const trade = press((api) =>
        api.setSubmits((_, take) => {
          take();
          return answer();
        }),
      );
      await trade.start();
      await pass(waitMs);
      expect(trade.steps).toEqual(["signing", "sending", "unsure"]);
      expect(trade.state.result).toMatchObject({ sent: { status: "submitted" } });
      expect(trade.api.submits).toHaveLength(1);
    },
  );

  test("a trade that didn't arrive is sent again as it is, at most 3 times", async () => {
    const trade = press((api) => api.setSubmits(noConnection));
    await trade.start();
    await pass(24_500);
    expect(trade.api.submits).toEqual(
      Array.from({ length: 4 }, () => ({
        id: QUOTE.id,
        transaction: `signed:${QUOTE.transaction}`,
      })),
    );
    expect(trade.asked).toHaveLength(1);
    // The API could still have taken it until 20 s, so this isn't certain yet.
    expect(trade.state.result).toBeUndefined();
    await pass(2_500);
    expect(trade.state.result).toEqual({ notSent: { why: "never_arrived" } });
  });

  test("the second send can arrive", async () => {
    const trade = press((api) =>
      api.setSubmits((_, take) => (api.submits.length === 1 ? noConnection() : take())),
    );
    await trade.start();
    expect(trade.state.result).toMatchObject({ sent: { status: "submitted" } });
    expect(trade.api.submits).toHaveLength(2);
  });

  test("isn't sent again once the price is 20 s old", async () => {
    const trade = press((api) => {
      api.setSubmits(noConnection);
      api.setTradeFail(true);
    });
    await trade.start();
    await pass(20_000);
    trade.api.setTradeFail(false);
    await pass(3_000);
    expect(trade.api.submits).toHaveLength(1);
  });

  test("only the status decides after a lost answer, not a refused second send", async () => {
    const trade = press((api) =>
      api.setSubmits(() =>
        api.submits.length === 1 ? noConnection() : errorResponse(429, "RATE_LIMITED"),
      ),
    );
    await trade.start();
    await pass(4_000);
    expect(trade.state.result).toBeUndefined();
    trade.api.setTrade({ status: "confirmed" });
    await pass(2_000);
    expect(trade.state.result).toMatchObject({ sent: { status: "confirmed" } });
  });

  test("keeps asking for as long as there's no connection", async () => {
    const trade = press((api) => {
      api.setSubmits((_, take) => {
        take();
        return noConnection();
      });
      api.setTradeFail(true);
    });
    await trade.start();
    await pass(120_000, 1_000);
    expect(trade.state.result).toBeUndefined();
    trade.api.setTradeFail(false);
    await pass(2_000);
    expect(trade.state.result).toMatchObject({ sent: { status: "submitted" } });
  });

  test("a clock that jumps ahead doesn't make it certain too early", async () => {
    const trade = press((api) => api.setSubmits(noConnection));
    await trade.start();
    jest.setSystemTime(Date.now() + 60 * 60_000);
    await pass(4_000);
    expect(trade.state.result).toBeUndefined();
  });

  test("a status asked early and answered late doesn't make it certain", async () => {
    const trade = press((api) => {
      api.setSubmits(noConnection);
      const { fetch } = api;
      api.fetch = async (request) => {
        const answer = await fetch(request);
        if (request.method === "GET") {
          await new Promise((resolve) => setTimeout(resolve, 19_000));
        }
        return answer;
      };
    });
    await trade.start();
    // The first two are asked at 0 and 21 s, and the second is answered at 40 s.
    await pass(41_000);
    expect(trade.state.result).toBeUndefined();
    await pass(20_000);
    expect(trade.state.result).toEqual({ notSent: { why: "never_arrived" } });
  });

  test("stopped while the wallet signs: nothing is sent", async () => {
    const trade = press();
    let sign = (_: string) => {};
    await trade.start(
      () =>
        new Promise((resolve) => {
          sign = resolve;
        }),
    );
    trade.stop();
    sign("signed:after");
    await pass(1_000);
    expect(trade.state.result).toBeNull();
    expect(trade.api.submits).toEqual([]);
  });

  test("stopped while unsure: it asks for nothing more", async () => {
    const trade = press((api) => api.setSubmits(noConnection));
    await trade.start();
    trade.stop();
    const before = trade.api.requests.length;
    await pass(10_000);
    expect(trade.state.result).toBeNull();
    expect(trade.api.requests).toHaveLength(before);
  });
});
