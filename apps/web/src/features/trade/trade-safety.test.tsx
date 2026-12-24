import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import { ERRORS } from "@repo/shared";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { pass } from "../../test/fake-clock";
import { setScreenWidth } from "../../test/screen";
import { SIGN_IN_UNAVAILABLE } from "../auth/sign-in";
import { tokenQueryKey } from "../tokens/query-keys";

// First: it stands in for the chart, which draws on a canvas that the test page doesn't have.
const { JUP, amount, button, click, confirmed, heading, noButton, review, tokenPage, type } =
  await import("../../test/trade-screen");
const { errorResponse, fakeQuote } = await import("../../test/fake-api");

beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(() => {
  // What still waits must run on this test's clock, or the next tests get stuck.
  cleanup();
  jest.runOnlyPendingTimers();
  jest.useRealTimers();
  setScreenWidth(1024);
});

const PAUSED = "Trading is paused right now. Your tokens stay in your wallet.";
const SELL_ONLY = "You can't buy this token here any more. You can still sell what you have.";
const TICK_AGAIN = "The price impact went up. Tick the box again to go on.";
const NOT_HERE = ERRORS.TOKEN_NOT_SUPPORTED.message;
const noForm = () => expect(screen.queryByRole("textbox", { name: /^Amount/ })).toBeNull();

describe("while trading is paused", () => {
  test("the panel says so in place of the form, and asks for no price", async () => {
    const { api } = await tokenPage({ tradingPaused: true });
    expect(screen.getByText(PAUSED)).toBeDefined();
    noForm();
    expect(api.quoteRequests).toEqual([]);
  });

  test("a phone says so in place of the Buy and Sell bar", async () => {
    await tokenPage({ tradingPaused: true, width: 390 });
    expect(screen.getByText(PAUSED)).toBeDefined();
    noButton("Buy");
    noButton("Sell");
  });

  test("a refused price is enough to notice it, and the amount is still there afterwards", async () => {
    const { api } = await tokenPage();
    api.setTradingPaused(true);
    type("100");
    await pass(1_000);
    expect(screen.getByText(PAUSED)).toBeDefined();
    noForm();
    expect(api.quoteRequests).toHaveLength(1);

    api.setTradingPaused(false);
    await pass(60_000, 1_000);
    expect(amount().value).toBe("100");
  });

  test("without a trade in the making, it's noticed within a minute", async () => {
    const { api } = await tokenPage();
    api.setTradingPaused(true);
    await pass(61_000, 1_000);
    expect(screen.getByText(PAUSED)).toBeDefined();
  });

  test("no price is asked for while it lasts", async () => {
    const { api } = await tokenPage();
    type("100");
    await pass(1_000);
    api.setTradingPaused(true);
    await pass(25_000);
    expect(screen.getByText(PAUSED)).toBeDefined();
    const asked = api.requests.length;
    await pass(25_000);
    expect(api.requests).toHaveLength(asked);
  });

  test("an open sheet stays open and says it", async () => {
    const { api } = await tokenPage({ width: 390 });
    click("Buy");
    await pass(200);
    api.setTradingPaused(true);
    type("100");
    await pass(1_000);
    noForm();
    expect(screen.getByRole("dialog").textContent).toContain(PAUSED);
  });

  test("the review goes away too", async () => {
    const { api } = await review();
    api.setTradingPaused(true);
    await pass(61_000, 1_000);
    expect(screen.getByText(PAUSED)).toBeDefined();
    noButton("Confirm buy");
  });

  test("the keyboard's place goes along when it was in the form", async () => {
    const { api } = await tokenPage();
    act(() => amount().focus());
    api.setTradingPaused(true);
    await pass(61_000, 1_000);
    expect(document.activeElement).toBe(screen.getByText(PAUSED));
  });

  test("the keyboard's place isn't taken from the rest of the page", async () => {
    const { api } = await tokenPage();
    const elsewhere = button("1W");
    act(() => amount().focus());
    act(() => elsewhere.focus());
    api.setTradingPaused(true);
    await pass(61_000, 1_000);
    expect(screen.getByText(PAUSED)).toBeDefined();
    expect(document.activeElement).toBe(elsewhere);
    api.setTradingPaused(false);
    await pass(61_000, 1_000);
    expect(amount()).toBeDefined();
    expect(document.activeElement).toBe(elsewhere);
  });

  test("a trade that runs goes on, and its result shows", async () => {
    const { api } = await confirmed();
    api.setTradingPaused(true);
    await pass(61_000, 1_000);
    expect(screen.queryByText(PAUSED)).toBeNull();
    api.setTrade({ status: "confirmed" });
    await pass(4_000);
    expect(heading("Bought about 122.99 JUP")).toBeDefined();
    click("Done");
    await pass(200);
    expect(screen.getByText(PAUSED)).toBeDefined();
  });

  test("on a phone, a trade that runs is still behind the bar", async () => {
    const { api } = await confirmed("buy", { width: 390 });
    click("Close");
    api.setTradingPaused(true);
    await pass(61_000, 1_000);
    click("Buy");
    await pass(200);
    expect(screen.getByRole("heading", { name: /longer than usual|Waiting for/ })).toBeDefined();
  });
});

describe("when nobody can tell if trading is paused", () => {
  test("a trade can be made: the API refuses it anyway while it's paused", async () => {
    await tokenPage({ statusFails: true });
    await pass(5_000);
    type("100");
    await pass(1_000);
    expect((button("Review buy") as HTMLButtonElement).disabled).toBe(false);
  });

  test("a refusal still says why, and can be tried again", async () => {
    const { api } = await tokenPage();
    api.setStatusFail(true);
    api.setQuotes(() => errorResponse(503, "FEATURE_DISABLED"));
    type("100");
    await pass(1_000);
    expect(screen.getByText("Trading is paused right now.")).toBeDefined();
    expect(button("Try again")).toBeDefined();
  });
});

const CLOSED = [
  ["high risk", { safety: { level: "high_risk", note: null } }],
  ["off the list", { isListed: false }],
] as const;

describe.each(CLOSED)("a token that is %s", (_, change) => {
  const details = { [JUP]: change };

  test("can be sold by someone who holds it, and not bought", async () => {
    const { api } = await tokenPage({ details });
    expect(screen.getByText(SELL_ONLY)).toBeDefined();
    noButton("Buy");
    noButton("Sell");
    type("50");
    await pass(1_000);
    click("Review sell");
    await pass(600);
    expect(heading("Review your sell")).toBeDefined();
    expect(api.quoteRequests.map(({ side }) => side)).toEqual(["sell"]);
  });

  test("on a phone, the bar only has Sell", async () => {
    await tokenPage({ details, width: 390 });
    noButton("Buy");
    click("Sell");
    await pass(200);
    expect(screen.getByText(SELL_ONLY)).toBeDefined();
    expect(amount().labels?.[0]?.textContent).toBe("Amount in JUP");
  });

  test("isn't offered to someone who holds none", async () => {
    const { api } = await tokenPage({ details, jup: 0n });
    expect(screen.getByText(NOT_HERE)).toBeDefined();
    noForm();
    expect(api.quoteRequests).toEqual([]);
  });

  test.each([1280, 390])("signed out: holders can sign in to sell, %d px wide", async (width) => {
    const { api } = await tokenPage({ details, signedIn: false, width });
    expect(screen.getByText(`${NOT_HERE} If you have some, sign in to sell it.`)).toBeDefined();
    noForm();
    expect(api.requests.map(({ url }) => new URL(url).pathname)).not.toContain("/v1/me/balances");
    click("Sign in to sell");
    await pass(200);
    expect(screen.getByLabelText("Email")).toBeDefined();
  });

  test("when sign-in can't load: says so, because the person may hold some", async () => {
    const { auth } = await tokenPage({ details, signedIn: false });
    await act(async () => auth.setState({ status: "unavailable" }));
    expect(screen.getByText(`${NOT_HERE} ${SIGN_IN_UNAVAILABLE}`)).toBeDefined();
    noButton("Sign in to sell");
  });
});

describe("a token that can't be bought any more", () => {
  const closed = { isListed: false };
  const details = { [JUP]: closed };

  test("a balance that can't be read doesn't lock a holder out", async () => {
    const { api } = await tokenPage({ details, balancesFail: true });
    await pass(5_000);
    expect(screen.getByText(SELL_ONLY)).toBeDefined();
    api.setBalancesFail(false);
    click("Try again");
    await pass(200);
    type("50");
    await pass(1_000);
    expect((button("Review sell") as HTMLButtonElement).disabled).toBe(false);
  });

  // What a refreshed page finds out while the person is here.
  async function endBuying({ queryClient }: Awaited<ReturnType<typeof tokenPage>>) {
    await act(async () => {
      queryClient.setQueryData(tokenQueryKey(JUP), (token: object) => ({ ...token, ...closed }));
    });
    await pass(1_000);
  }

  test("dollars typed for a buy never turn into tokens for a sell", async () => {
    const page = await tokenPage();
    type("100");
    await pass(1_000);
    await endBuying(page);
    expect(screen.getByText(SELL_ONLY)).toBeDefined();
    expect(amount().value).toBe("");
    expect(amount().labels?.[0]?.textContent).toBe("Amount in JUP");
    expect(page.api.quoteRequests.map(({ side }) => side)).toEqual(["buy"]);
  });

  test("a buy in review goes back to the form, without its amount", async () => {
    const page = await review();
    await endBuying(page);
    expect(screen.getByText(SELL_ONLY)).toBeDefined();
    expect(amount().value).toBe("");
    noButton("Confirm buy");
    noButton("Confirm sell");
  });

  test("an amount typed for a sell stays", async () => {
    const page = await tokenPage();
    click("Sell");
    type("50");
    await pass(1_000);
    await endBuying(page);
    expect(screen.getByText(SELL_ONLY)).toBeDefined();
    expect(amount().value).toBe("50");
  });

  test.each([1280, 390])("a sell in review goes on, %d px wide", async (width) => {
    const page = await review("sell", { width });
    await endBuying(page);
    expect(heading("Review your sell")).toBeDefined();
    click("Confirm sell");
    await pass(0);
    expect(page.api.submits).toHaveLength(1);
  });

  test("a result that is on the screen stays", async () => {
    const page = await confirmed("sell");
    page.api.setTrade({ status: "confirmed" });
    await pass(4_000);
    expect(heading("Sold 50 JUP")).toBeDefined();
    await endBuying(page);
    expect(heading("Sold 50 JUP")).toBeDefined();
  });

  test("a buy refused for that reason looks at the token again, and offers the sell", async () => {
    const changes: Record<string, object> = {};
    const { api } = await tokenPage({ details: changes });
    changes[JUP] = closed;
    api.setQuotes(() => errorResponse(400, "TOKEN_NOT_SUPPORTED"));
    type("100");
    await pass(1_000);
    expect(screen.getByText(SELL_ONLY)).toBeDefined();
    expect(amount().value).toBe("");
  });

  test("selling all of it ends with the receipt, then nothing is left to do", async () => {
    const page = await tokenPage({ details });
    fireEvent.click(button("100%"));
    await pass(1_000);
    click("Review sell");
    await pass(600);
    click("Confirm sell");
    await pass(0);
    page.api.setTrade({ status: "confirmed" });
    page.api.setBalances({ tokens: { [JUP]: 0n } });
    await pass(4_000);
    expect(heading("Sold 1,204.5 JUP")).toBeDefined();
    click("Done");
    await pass(200);
    expect(screen.getByText(NOT_HERE)).toBeDefined();
  });
});

describe("a trade that moves the price a lot", () => {
  const tick = () => screen.queryByRole("checkbox") as HTMLInputElement | null;
  const tickLabel = () => tick()?.labels?.[0]?.textContent;
  const canConfirm = () => !(button("Confirm buy") as HTMLButtonElement).disabled;

  // Answers like the API: from 5% on, only when it was asked for.
  async function moving(bps: number) {
    const page = await tokenPage();
    const market = { bps };
    page.api.setQuotes((request) =>
      market.bps >= 500 && !request.acceptHighImpact
        ? errorResponse(400, "PRICE_IMPACT_TOO_HIGH")
        : Response.json(
            fakeQuote(request, {
              priceImpactBps: market.bps,
              transaction: `price-${page.api.quoteRequests.length}`,
            }),
          ),
    );
    type("100");
    await pass(1_000);
    return { ...page, market };
  }

  async function reviewing(bps: number) {
    const page = await moving(bps);
    click("Show the price");
    await pass(200);
    click("Review buy");
    await pass(600);
    return page;
  }

  test("is refused at first, and its price is shown on request, with what it costs", async () => {
    const { api } = await moving(720);
    expect(screen.getByText("Fake PRICE_IMPACT_TOO_HIGH. Try a smaller amount.")).toBeDefined();
    noButton("Try again");
    click("Show the price");
    await pass(200);
    expect(api.quoteRequests.map(({ acceptHighImpact }) => acceptHighImpact)).toEqual([
      false,
      true,
    ]);
    expect(
      screen.getByText("This trade moves the price by 7.2%. That costs you about $7.20."),
    ).toBeDefined();
  });

  test("needs a tick before Confirm works", async () => {
    const { auth } = await reviewing(720);
    expect(tickLabel()).toBe("I accept a price impact of up to 8%.");
    expect(tick()?.checked).toBe(false);
    expect(canConfirm()).toBe(false);
    click("Confirm buy");
    fireEvent.click(tick() as HTMLElement);
    expect(canConfirm()).toBe(true);
    fireEvent.click(tick() as HTMLElement);
    expect(canConfirm()).toBe(false);
    fireEvent.click(tick() as HTMLElement);
    click("Confirm buy");
    await pass(0);
    expect(auth.calls.signed.map(({ transaction }) => transaction)).toEqual(["price-2"]);
  });

  test("a small rise keeps the tick, a rise above the accepted number asks again", async () => {
    const { market } = await reviewing(720);
    fireEvent.click(tick() as HTMLElement);
    market.bps = 800;
    await pass(15_500);
    expect(screen.getByText(/moves the price by 8%/)).toBeDefined();
    expect(canConfirm()).toBe(true);

    market.bps = 801;
    await pass(15_000);
    expect(tickLabel()).toBe("I accept a price impact of up to 9%.");
    expect(tick()?.checked).toBe(false);
    expect(canConfirm()).toBe(false);
  });

  test("a fall keeps the accepted number, and under 5% nothing has to be accepted", async () => {
    const { market } = await reviewing(720);
    fireEvent.click(tick() as HTMLElement);
    market.bps = 550;
    await pass(15_500);
    expect(tickLabel()).toBe("I accept a price impact of up to 8%.");
    expect(canConfirm()).toBe(true);
    market.bps = 499;
    await pass(15_000);
    expect(tick()).toBeNull();
    expect(canConfirm()).toBe(true);
  });

  test("exactly 5% needs it too", async () => {
    await reviewing(500);
    expect(
      screen.getByText(/moves the price by 5%\. That costs you about \$5\.00\./),
    ).toBeDefined();
    expect(tickLabel()).toBe("I accept a price impact of up to 5%.");
    expect(canConfirm()).toBe(false);
  });

  test("its price can still be shown after a long wait", async () => {
    await moving(720);
    await pass(65_000, 1_000);
    click("Show the price");
    await pass(200);
    expect(screen.getByText(/moves the price by 7\.2%/)).toBeDefined();
  });

  test("a press right after the number got worse was meant for the old one", async () => {
    const { market } = await reviewing(720);
    market.bps = 4_000;
    for (let i = 0; i < 200 && tickLabel() !== "I accept a price impact of up to 40%."; i++) {
      await pass(100);
    }
    expect(tickLabel()).toBe("I accept a price impact of up to 40%.");
    fireEvent.click(tick() as HTMLElement);
    expect(tick()?.checked).toBe(false);
    expect(canConfirm()).toBe(false);
    await pass(500);
    fireEvent.click(tick() as HTMLElement);
    expect(canConfirm()).toBe(true);
  });

  test("a new price with the same number doesn't stop the tick", async () => {
    const { api } = await reviewing(720);
    const asked = api.quoteRequests.length;
    for (let i = 0; i < 200 && api.quoteRequests.length === asked; i++) {
      await pass(100);
    }
    expect(api.quoteRequests).toHaveLength(asked + 1);
    fireEvent.click(tick() as HTMLElement);
    expect(tick()?.checked).toBe(true);
  });

  test("says so when a tick doesn't count any more, also to a screen reader", async () => {
    const { market } = await reviewing(720);
    expect(screen.queryByText(TICK_AGAIN)).toBeNull();
    fireEvent.click(tick() as HTMLElement);
    expect(screen.queryByText(TICK_AGAIN)).toBeNull();
    market.bps = 900;
    await pass(15_500);
    expect(screen.getByText(TICK_AGAIN).closest("[role=status]")).not.toBeNull();
    fireEvent.click(tick() as HTMLElement);
    expect(screen.queryByText(TICK_AGAIN)).toBeNull();
  });

  test("a tick keeps the price fresh for another minute", async () => {
    await reviewing(720);
    await pass(55_000, 1_000);
    fireEvent.click(tick() as HTMLElement);
    await pass(30_000, 1_000);
    expect(canConfirm()).toBe(true);
  });

  test("a sell tells what the impact takes from what comes out", async () => {
    const { api } = await tokenPage();
    api.setQuotes((request) => Response.json(fakeQuote(request, { priceImpactBps: 720 })));
    click("Sell");
    type("50");
    await pass(1_000);
    click("Review sell");
    await pass(600);
    // 122.99 is what is left after 7.2%: 122.99 × 7.2 / 92.8 = 9.5424, rounded up.
    expect(screen.getByText(/That costs you about \$9\.55\./)).toBeDefined();
    expect((button("Confirm sell") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(tick() as HTMLElement);
    expect((button("Confirm sell") as HTMLButtonElement).disabled).toBe(false);
  });

  test("Back and a new review ask again", async () => {
    await reviewing(720);
    fireEvent.click(tick() as HTMLElement);
    click("Back");
    click("Review buy");
    await pass(600);
    expect(tick()?.checked).toBe(false);
  });

  test("another amount is refused at first again", async () => {
    const { api } = await moving(720);
    click("Show the price");
    await pass(200);
    type("90");
    await pass(1_000);
    expect(api.quoteRequests.at(-1)).toMatchObject({
      amountRaw: "90000000",
      acceptHighImpact: false,
    });
    expect(button("Show the price")).toBeDefined();
  });

  test("an impact that takes everything has no cost to tell", async () => {
    await moving(10_000);
    click("Show the price");
    await pass(200);
    expect(screen.getByText("This trade moves the price by 100%.")).toBeDefined();
  });

  test("under 5% there is nothing to accept", async () => {
    await moving(499);
    expect(screen.getByText("This trade moves the price by 4.99%.")).toBeDefined();
    click("Review buy");
    await pass(600);
    expect(tick()).toBeNull();
    expect(canConfirm()).toBe(true);
  });
});
