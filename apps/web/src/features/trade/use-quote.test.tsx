import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import { focusManager, onlineManager } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { AppProviders } from "../../app/app";
import { createQueryClient } from "../../app/query-client";
import { createWebApi } from "../../lib/api";
import { createFakeApi, errorResponse, fakeQuote } from "../../test/fake-api";
import { createFakeAuth } from "../../test/fake-auth";
import { pass } from "../../test/fake-clock";
import type { Side } from "./amount";
import { useInUse } from "./use-in-use";
import { QUOTE_TIMING, useQuote } from "./use-quote";

const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
const HOUR_MS = 60 * 60 * 1000;

type Trade = { side: Side; mint: string; amountRaw: bigint | null; slippageBps: number };
const BUY: Trade = { side: "buy", mint: JUP, amountRaw: 100_000_000n, slippageBps: 50 };

beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(() => {
  // What still waits must run on this test's clock, or the next tests get stuck.
  cleanup();
  jest.runOnlyPendingTimers();
  focusManager.setFocused(undefined);
  onlineManager.setOnline(true);
  jest.useRealTimers();
});

function setup({ trade = BUY, auth = createFakeAuth({ status: "signed-in" }) } = {}) {
  const api = createFakeApi();
  const queryClient = createQueryClient();
  const client = createWebApi("http://api.test", auth.getAccessToken, api.fetch);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <auth.Provider>
      <AppProviders queryClient={queryClient} api={client}>
        {children}
      </AppProviders>
    </auth.Provider>
  );
  // As the panel uses them: together.
  const { result, rerender } = renderHook(
    (props: Trade) => {
      const { inUse, touch } = useInUse(QUOTE_TIMING.idleMs);
      return { quote: useQuote({ ...props, inUse }), touch };
    },
    { wrapper, initialProps: trade },
  );
  return {
    api,
    auth,
    now: () => result.current.quote,
    touch: () => act(() => result.current.touch()),
    refresh: () => act(() => result.current.quote.refresh()),
    show: (changes: Partial<Trade>) => rerender({ ...trade, ...changes }),
  };
}

// The amount of the price on the screen, or null when none is shown.
const shown = (quote: ReturnType<typeof useQuote>) =>
  quote.state === "ready" ? quote.quote.inAmountRaw : null;

describe("asking for a price", () => {
  test("sends the trade as the API wants it, then shows the answer", async () => {
    const { api, now } = setup();
    expect(now().state).toBe("loading");
    await pass(400);
    expect(api.quoteRequests).toEqual([
      {
        side: "buy",
        mint: JUP,
        amountRaw: "100000000",
        slippageBps: 50,
        acceptHighImpact: false,
      },
    ]);
    expect(shown(now())).toBe("100000000");
  });

  test("waits until typing stops: one request, for the last amount", async () => {
    const { api, show } = setup({ trade: { ...BUY, amountRaw: null } });
    await pass(1_000);
    show({ amountRaw: 1n });
    await pass(100);
    show({ amountRaw: 12n });
    await pass(100);
    show({ amountRaw: 125n });
    await pass(1_000);
    expect(api.quoteRequests.map((request) => request.amountRaw)).toEqual(["125"]);
  });

  test("never shows the old amount's price while the new one is on its way", async () => {
    const { now, show } = setup();
    await pass(400);
    show({ amountRaw: 200_000_000n });
    expect(now().state).toBe("loading");
    await pass(300);
    expect(now().state).toBe("loading");
    await pass(200);
    expect(shown(now())).toBe("200000000");
  });

  test("drops a late answer for an old amount", async () => {
    const { api, now, show } = setup();
    const slow = Promise.withResolvers<Response>();
    api.setQuotes((request) =>
      request.amountRaw === "100000000" ? slow.promise : Response.json(fakeQuote(request)),
    );
    await pass(500);
    show({ amountRaw: 200_000_000n });
    await pass(500);
    expect(shown(now())).toBe("200000000");

    slow.resolve(Response.json(fakeQuote({ side: "buy", mint: JUP, amountRaw: "100000000" })));
    await pass(200);
    expect(api.quoteRequests).toHaveLength(2);
    expect(shown(now())).toBe("200000000");
  });

  test.each<[string, Partial<Trade>]>([
    ["side", { side: "sell" }],
    ["token", { mint: "So11111111111111111111111111111111111111112" }],
    ["slippage", { slippageBps: 100 }],
  ])("asks again when the %s changes", async (_, change) => {
    const { api, now, show } = setup();
    await pass(400);
    show(change);
    expect(now().state).toBe("loading");
    await pass(500);
    expect(api.quoteRequests).toHaveLength(2);
    expect(api.quoteRequests[1]).toMatchObject(change);
    expect(now().state).toBe("ready");
  });

  test("asks for nothing without an amount", async () => {
    const { api, now, show, refresh } = setup({ trade: { ...BUY, amountRaw: null } });
    refresh();
    await pass(1_000);
    expect(now().state).toBe("none");
    expect(api.quoteRequests).toHaveLength(0);
    show({ amountRaw: 100_000_000n });
    await pass(500);
    show({ amountRaw: null });
    expect(now().state).toBe("none");
    await pass(16_000);
    expect(api.quoteRequests).toHaveLength(1);
  });

  test("asks for nothing when signed out, and asks after signing in", async () => {
    const auth = createFakeAuth();
    const { api, now } = setup({ auth });
    await pass(1_000);
    expect(now().state).toBe("none");
    expect(api.quoteRequests).toHaveLength(0);

    auth.setState({ status: "signed-in" });
    await pass(500);
    expect(now().state).toBe("ready");
  });
});

describe("keeping it fresh", () => {
  test("asks again after 15 seconds, and keeps the price on the screen meanwhile", async () => {
    const { api, now } = setup();
    await pass(400);
    const second = Promise.withResolvers<Response>();
    api.setQuotes(() => second.promise);
    await pass(14_500);
    expect(api.quoteRequests).toHaveLength(1);
    await pass(600);
    expect(api.quoteRequests).toHaveLength(2);
    expect(now().state).toBe("ready");
  });

  test("stops 60 seconds after the last touch, then says the price is paused", async () => {
    const { api, now } = setup();
    await pass(60_000);
    const asked = api.quoteRequests.length;
    expect(asked).toBe(4);
    await pass(20_000);
    expect(now().state).toBe("paused");
    await pass(60_000);
    expect(api.quoteRequests).toHaveLength(asked);
  });

  test("Refresh price sends one request, not one for the touch and one for the button", async () => {
    const { api, now, touch, refresh } = setup();
    await pass(90_000);
    const asked = api.quoteRequests.length;
    touch();
    refresh();
    expect(now().state).toBe("loading");
    await pass(200);
    expect(now().state).toBe("ready");
    expect(api.quoteRequests).toHaveLength(asked + 1);
  });

  test("asks for nothing in a hidden tab, and at once when it's back", async () => {
    const { api, now } = setup();
    await pass(400);
    act(() => focusManager.setFocused(false));
    await pass(30_000);
    expect(api.quoteRequests).toHaveLength(1);
    expect(now().state).not.toBe("ready");

    act(() => focusManager.setFocused(true));
    await pass(200);
    expect(api.quoteRequests).toHaveLength(2);
    expect(now().state).toBe("ready");
  });

  test.each([-HOUR_MS, HOUR_MS])("works on a computer whose clock is off by %d ms", async (off) => {
    const { api, now } = setup();
    api.setQuotes((request) =>
      Response.json(
        fakeQuote(request, { expiresAt: new Date(Date.now() + 20_000 - off).toISOString() }),
      ),
    );
    await pass(400);
    expect(now().state).toBe("ready");
  });
});

describe("when there is no price", () => {
  test("gives the API's error, and only asks again when the person does", async () => {
    const { api, now, refresh } = setup();
    api.setQuotes(() => errorResponse(503, "QUOTE_BUSY"));
    await pass(400);
    expect(now()).toMatchObject({ state: "failed", error: { code: "QUOTE_BUSY" } });
    await pass(40_000);
    expect(api.quoteRequests).toHaveLength(1);

    const answer = Promise.withResolvers<Response>();
    api.setQuotes(() => answer.promise);
    refresh();
    await pass(200);
    expect(now().state).toBe("loading");
    answer.resolve(Response.json(fakeQuote({ side: "buy", mint: JUP, amountRaw: "100000000" })));
    await pass(200);
    expect(now().state).toBe("ready");
    expect(api.quoteRequests).toHaveLength(2);
  });

  test("a failed refresh hides the price once it's 20 seconds old, then tries again", async () => {
    const { api, now } = setup();
    await pass(400);
    api.setQuotes(() => errorResponse(503, "QUOTE_BUSY"));
    await pass(19_500);
    expect(api.quoteRequests).toHaveLength(2);
    expect(now().state).toBe("ready");
    await pass(600);
    expect(now()).toMatchObject({ state: "failed", error: { code: "QUOTE_BUSY" } });

    api.setQuotes((request) => Response.json(fakeQuote(request)));
    await pass(10_500);
    expect(now().state).toBe("ready");
  });

  test("keeps saying what went wrong while it tries again by itself", async () => {
    const { api, now, refresh } = setup();
    await pass(400);
    api.setQuotes(() => errorResponse(503, "QUOTE_BUSY"));
    await pass(20_500);
    expect(now().state).toBe("failed");
    const answer = Promise.withResolvers<Response>();
    api.setQuotes(() => answer.promise);
    await pass(10_000);
    expect(api.quoteRequests).toHaveLength(3);
    expect(now().state).toBe("failed");
    // The person asks: now they see that it's on its way.
    refresh();
    expect(now().state).toBe("loading");
    expect(api.quoteRequests).toHaveLength(3);
    answer.resolve(errorResponse(503, "QUOTE_BUSY"));
    await pass(200);
    expect(now().state).toBe("failed");
  });

  test("without a connection it says so, and doesn't ask by itself when it's back", async () => {
    onlineManager.setOnline(false);
    const { api, now } = setup();
    api.setQuotes(() => Promise.reject(new TypeError("Failed to fetch")));
    await pass(1_000);
    expect(now().state).toBe("failed");
    const asked = api.quoteRequests.length;
    await pass(300_000, 1_000);
    act(() => onlineManager.setOnline(true));
    await pass(1_000);
    expect(api.quoteRequests).toHaveLength(asked);
  });

  test("a request that never answers ends as a failure", async () => {
    const { api, now } = setup();
    api.setQuotes(() => new Promise(() => {}));
    await pass(19_000);
    expect(now().state).toBe("loading");
    await pass(3_000);
    expect(now().state).toBe("failed");
  });
});
