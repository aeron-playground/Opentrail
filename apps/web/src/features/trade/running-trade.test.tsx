import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import type { WsServerMessage } from "@repo/shared/ws";
import { act, cleanup, render } from "@testing-library/react";
import { AppProviders } from "../../app/app";
import { createQueryClient } from "../../app/query-client";
import { createWebApi } from "../../lib/api";
import {
  createFakeApi,
  errorResponse,
  FAKE_ME,
  FAKE_SIGNATURE,
  fakeQuote,
} from "../../test/fake-api";
import { createFakeAuth } from "../../test/fake-auth";
import { pass } from "../../test/fake-clock";
import { fakeSockets } from "../../test/fake-socket";
import { LiveUpdates } from "../live/live-updates";
import { useBalances } from "../wallet/use-balances";
import { type RunningTradeControls, useRunningTrade } from "./running-trade";

const JUP = { mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", symbol: "JUP", decimals: 6 };
const QUOTE = fakeQuote({ side: "buy", mint: JUP.mint, amountRaw: "25000000" });
const OTHER = fakeQuote({ side: "sell", mint: JUP.mint, amountRaw: "1000000" });

beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(() => {
  cleanup();
  jest.runOnlyPendingTimers();
  jest.useRealTimers();
});

async function setup() {
  const auth = createFakeAuth({ status: "signed-in" });
  const api = createFakeApi();
  const sockets = fakeSockets();
  const client = createWebApi("http://api.test", auth.getAccessToken, api.fetch);
  const queryClient = createQueryClient();
  let controls: RunningTradeControls | undefined;
  function Page() {
    controls = useRunningTrade();
    // A screen that shows the balance.
    useBalances();
    return null;
  }
  const app = (page: string) => (
    <auth.Provider>
      <AppProviders queryClient={queryClient} api={client}>
        <LiveUpdates url="ws://api.test/v1/ws" createSocket={sockets.create} />
        <Page key={page} />
      </AppProviders>
    </auth.Provider>
  );
  const { rerender } = render(app("first"));
  await pass(200);
  const now = () => {
    if (controls === undefined) {
      throw new Error("The page didn't render.");
    }
    return controls;
  };
  const reads = (path: string) =>
    api.requests.filter((r) => r.method === "GET" && new URL(r.url).pathname === path).length;
  return {
    api,
    auth,
    sockets,
    now,
    step: () => now().trade?.progress.step,
    statusReads: () => reads(`/v1/swaps/${QUOTE.id}`),
    balanceReads: () => reads("/v1/me/balances"),
    openPage: (page: string) => rerender(app(page)),
    clear: () => act(() => now().clear()),
    confirm: async (quote = QUOTE) => {
      act(() => now().confirm(quote, JUP));
      await pass(0);
    },
  };
}

describe("useRunningTrade", () => {
  test("nothing runs at first", async () => {
    const app = await setup();
    expect(app.now()).toMatchObject({ trade: null, open: false });
  });

  test("follows a trade from the press to the result", async () => {
    const app = await setup();
    let sign = (_: string) => {};
    app.auth.setSign(
      () =>
        new Promise((resolve) => {
          sign = resolve;
        }),
    );
    await app.confirm();
    expect(app.now()).toMatchObject({
      open: true,
      trade: { quote: QUOTE, token: JUP, progress: { step: "signing" } },
    });
    expect(app.auth.calls.signed).toEqual([
      { transaction: QUOTE.transaction, address: FAKE_ME.walletAddress },
    ]);

    sign("signed");
    await pass(0);
    expect(app.now().trade?.progress).toEqual({
      step: "confirming",
      slow: false,
      signature: FAKE_SIGNATURE,
    });

    app.api.setTrade({ status: "confirmed" });
    await pass(2_000);
    expect(app.now()).toMatchObject({
      open: false,
      trade: {
        progress: {
          step: "confirmed",
          status: { id: QUOTE.id, signature: FAKE_SIGNATURE },
          at: expect.any(Date),
        },
      },
    });
  });

  test("two presses make one trade", async () => {
    const app = await setup();
    act(() => {
      app.now().confirm(QUOTE, JUP);
      app.now().confirm(QUOTE, JUP);
    });
    await pass(0);
    expect(app.auth.calls.signed).toHaveLength(1);
    // Not while it waits for Solana either.
    await app.confirm(OTHER);
    expect(app.auth.calls.signed).toHaveLength(1);
    expect(app.now().trade?.quote).toBe(QUOTE);
  });

  test("the next trade can start once this one ended", async () => {
    const app = await setup();
    await app.confirm();
    app.api.setTrade({ status: "confirmed" });
    await pass(2_000);
    app.api.setTrade({ status: "built" });
    await app.confirm(OTHER);
    expect(app.now()).toMatchObject({ open: true, trade: { quote: OTHER } });
    expect(app.step()).toBe("confirming");
  });

  test("a trade that wasn't sent says why, and the next one can start", async () => {
    const app = await setup();
    app.api.setSubmits(() => errorResponse(409, "QUOTE_EXPIRED"));
    await app.confirm();
    expect(app.now()).toMatchObject({
      open: false,
      trade: { progress: { step: "not-sent", reason: { why: "price_expired" } } },
    });
    app.api.setSubmits((_, take) => take());
    await app.confirm(OTHER);
    expect(app.step()).toBe("confirming");
  });

  test("the next one can start right after the wallet refused", async () => {
    const app = await setup();
    app.auth.setSign(() => Promise.reject(new Error("fake: refused")));
    // The refusal comes before the screen has shown "signing" even once.
    await act(async () => {
      app.now().confirm(QUOTE, JUP);
      for (let i = 0; i < 50; i++) {
        await null;
      }
    });
    expect(app.now()).toMatchObject({
      open: false,
      trade: { progress: { step: "not-sent", reason: { why: "signing" } } },
    });
    app.auth.setSign(async () => "signed");
    await app.confirm();
    expect(app.step()).toBe("confirming");
  });

  test("a trade whose answer got lost is still open", async () => {
    const app = await setup();
    app.api.setSubmits(() => Promise.reject(new TypeError("Failed to fetch")));
    app.api.setTradeFail(true);
    await app.confirm();
    expect(app.now()).toMatchObject({ open: true, trade: { progress: { step: "unsure" } } });
  });

  test.each(["failed", "expired"] as const)("ends as %s, with the API's words", async (status) => {
    const app = await setup();
    await app.confirm();
    app.api.setTrade({ status, message: "Fake words." });
    await pass(2_000);
    expect(app.now()).toMatchObject({
      open: false,
      trade: { progress: { step: status, status: { message: "Fake words." } } },
    });
  });

  test("a live message shows the result at once", async () => {
    const app = await setup();
    await act(async () => app.sockets.latest().opened());
    await app.confirm();
    app.api.setTrade({ status: "confirmed" });
    const message: WsServerMessage = {
      v: 1,
      type: "swap.status",
      id: QUOTE.id,
      status: "confirmed",
      signature: FAKE_SIGNATURE,
      reason: null,
      message: null,
    };
    await act(async () => app.sockets.latest().receive(JSON.stringify(message)));
    await pass(200);
    expect(app.step()).toBe("confirmed");
  });

  test("a failed status read keeps the trade open", async () => {
    const app = await setup();
    await app.confirm();
    app.api.setTradeFail(true);
    await pass(10_000);
    expect(app.now()).toMatchObject({ open: true, trade: { progress: { step: "confirming" } } });
    app.api.setTradeFail(false);
    app.api.setTrade({ status: "confirmed" });
    await pass(2_000);
    expect(app.step()).toBe("confirmed");
  });

  test("after 60 s it says it takes long, and keeps looking", async () => {
    const app = await setup();
    await app.confirm();
    await pass(59_000, 500);
    expect(app.now().trade?.progress).toEqual({
      step: "confirming",
      slow: false,
      signature: FAKE_SIGNATURE,
    });
    await pass(1_500);
    expect(app.now().trade?.progress).toEqual({
      step: "confirming",
      slow: true,
      signature: FAKE_SIGNATURE,
    });
    app.api.setTrade({ status: "expired" });
    await pass(2_000);
    expect(app.step()).toBe("expired");
  });

  test("stops looking once it ended", async () => {
    const app = await setup();
    await app.confirm();
    app.api.setTrade({ status: "confirmed" });
    await pass(2_000);
    expect(app.step()).toBe("confirmed");
    const ended = app.now().trade?.progress;
    const reads = app.statusReads();
    await pass(10_000);
    expect(app.statusReads()).toBe(reads);
    expect(app.now().trade?.progress).toEqual(ended);
  });

  // The API keeps a balance for 5 s, so the first read can still be the old one.
  test.each(["confirmed", "failed"] as const)(
    "reads the balance at once when it %s, and again after 6 s",
    async (status) => {
      const app = await setup();
      await app.confirm();
      const before = app.balanceReads();
      app.api.setTrade({ status });
      await pass(2_000);
      expect(app.balanceReads()).toBe(before + 1);
      // Closing the result doesn't cancel the second read.
      app.clear();
      await pass(6_000);
      expect(app.balanceReads()).toBe(before + 2);
    },
  );

  test("clear puts away a trade that ended, never one that's open", async () => {
    const app = await setup();
    await app.confirm();
    app.clear();
    expect(app.step()).toBe("confirming");
    app.api.setTrade({ status: "confirmed" });
    await pass(2_000);
    app.clear();
    expect(app.now()).toMatchObject({ trade: null, open: false });
  });

  test("changing page keeps it", async () => {
    const app = await setup();
    await app.confirm();
    app.openPage("second");
    expect(app.now()).toMatchObject({ open: true, trade: { quote: QUOTE } });
    app.api.setTrade({ status: "confirmed" });
    await pass(2_000);
    expect(app.step()).toBe("confirmed");
  });

  test("signing out clears it, and nothing more is signed or sent", async () => {
    const app = await setup();
    let sign = (_: string) => {};
    app.auth.setSign(
      () =>
        new Promise((resolve) => {
          sign = resolve;
        }),
    );
    await app.confirm();
    expect(app.step()).toBe("signing");
    app.auth.setState({ status: "signed-out" });
    await pass(0);
    expect(app.now()).toMatchObject({ trade: null, open: false });
    app.auth.setState({ status: "signed-in" });
    sign("signed");
    await pass(1_000);
    expect(app.api.submits).toEqual([]);
    expect(app.now().trade).toBeNull();
  });
});
