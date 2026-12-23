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
const { errorResponse } = await import("../../test/fake-api");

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
