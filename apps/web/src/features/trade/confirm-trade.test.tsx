import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import { ERRORS, SWAP_EXPIRED_MESSAGE, SWAP_FAILURE_MESSAGES } from "@repo/shared";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { pass } from "../../test/fake-clock";
import { setScreenWidth } from "../../test/screen";
import type { SwapStatus } from "./send-trade";

// The chart draws on a canvas, which the test page doesn't have.
await import("../../test/fake-chart");

const { createFakeApi, errorResponse, fakeQuote, FAKE_SIGNATURE } = await import(
  "../../test/fake-api"
);
const { createFakeAuth } = await import("../../test/fake-auth");
const { renderRoute } = await import("../../test/render-route");

const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const FUNDED = { usdc: 412_083_412n, sol: 20_000_000n, tokens: { [JUP]: 1_204_500_000n } };
const EXPLORER = `https://solscan.io/tx/${FAKE_SIGNATURE}`;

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

const button = (name: string) => screen.getByRole("button", { name });
const noButton = (name: string) => expect(screen.queryByRole("button", { name })).toBeNull();
const click = (name: string) => fireEvent.click(button(name));
const heading = (name: string) => screen.getByRole("heading", { name });
const amount = () => screen.getByRole("textbox", { name: /^Amount/ }) as HTMLInputElement;
const type = (text: string) => fireEvent.change(amount(), { target: { value: text } });
const rows = () =>
  Object.fromEntries(
    [...document.querySelectorAll("dl > div")].map((row) => [
      row.querySelector("dt")?.textContent,
      row.querySelector("dd")?.textContent,
    ]),
  );

/** Every price has its own transaction, so a test can tell which one was signed. */
async function tokenPage({ width = 1280, signedIn = true, meFails = false } = {}) {
  setScreenWidth(width);
  const auth = createFakeAuth({ status: signedIn ? "signed-in" : "signed-out" });
  const api = createFakeApi({ balances: FUNDED, meFails });
  api.setQuotes((request) =>
    Response.json(fakeQuote(request, { transaction: `price-${api.quoteRequests.length}` })),
  );
  const app = await renderRoute(`/token/${JUP}`, { auth, api });
  await pass(500);
  return { ...app, auth, api };
}

/** On the review, past the moment in which Confirm ignores presses. */
async function review(
  side: "buy" | "sell" = "buy",
  options: { width?: number; meFails?: boolean } = {},
) {
  const page = await tokenPage(options);
  if (options.width !== undefined && options.width < 1024) {
    click(side === "buy" ? "Buy" : "Sell");
    await pass(200);
  } else if (side === "sell") {
    click("Sell");
  }
  type(side === "buy" ? "100" : "50");
  await pass(1_000);
  click(`Review ${side}`);
  await pass(600);
  return page;
}

async function confirmed(side: "buy" | "sell" = "buy", options: { width?: number } = {}) {
  const page = await review(side, options);
  click(`Confirm ${side}`);
  await pass(0);
  return page;
}

describe("the review", () => {
  test("needs a price that can be used", async () => {
    await tokenPage();
    const disabled = () => (button("Review buy") as HTMLButtonElement).disabled;
    expect(disabled()).toBe(true);
    type("100");
    await pass(300);
    expect(disabled()).toBe(true);
    await pass(700);
    expect(disabled()).toBe(false);
    type("0.5");
    expect(disabled()).toBe(true);
  });

  test("isn't there for someone who is signed out", async () => {
    await tokenPage({ signedIn: false });
    noButton("Review buy");
    expect(button("Sign in to buy")).toBeDefined();
  });

  test("a buy: what goes out, what comes in, and every cost", async () => {
    await review("buy");
    expect(rows()).toEqual({
      "You pay": "$100.00",
      "You get about": "122.99 JUP",
      "At least": "122.37 JUP",
      Price: "$0.8123",
      "Platform fee (0.1%)": "$0.10",
      "Network fee, at most": "Less than $0.01",
      "New token accounts (one time)": "None",
    });
    expect(
      screen.getByText(
        "If you would get less than 122.37 JUP, the trade fails and only the network fee is used.",
      ),
    ).toBeDefined();
    expect(button("Confirm buy")).toBeDefined();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  test("a sell", async () => {
    await review("sell");
    expect(heading("Review your sell")).toBeDefined();
    expect(rows()).toMatchObject({ "You sell": "50 JUP", "You get about": "$122.89" });
    expect(button("Confirm sell")).toBeDefined();
  });

  test("shows the cost of new token accounts, and no platform fee when it's off", async () => {
    const { api } = await tokenPage();
    api.setQuotes((request) =>
      Response.json(
        fakeQuote(request, { accountRentLamports: "754475", feeBps: 0, feeUsdcMicro: "0" }),
      ),
    );
    type("100");
    await pass(1_000);
    click("Review buy");
    expect(rows()["New token accounts (one time)"]).toBe("$0.09");
    expect(Object.keys(rows()).join()).not.toContain("Platform fee");
  });

  test("takes the keyboard's place to its heading, and Back takes it to the form", async () => {
    await review();
    expect(document.activeElement).toBe(heading("Review your buy"));
    click("Back");
    expect(amount().value).toBe("100");
    expect(document.activeElement?.contains(amount())).toBe(true);
    expect(document.activeElement).not.toBe(document.body);
  });

  test("a double click on Review doesn't confirm", async () => {
    const { auth } = await tokenPage();
    type("100");
    await pass(1_000);
    click("Review buy");
    await pass(300);
    click("Confirm buy");
    await pass(100);
    expect(auth.calls.signed).toEqual([]);
    await pass(200);
    click("Confirm buy");
    await pass(0);
    expect(auth.calls.signed).toHaveLength(1);
  });

  test("the price stays fresh, and the one on the screen is signed", async () => {
    const { api, auth } = await review();
    api.setQuotes((request) =>
      Response.json(fakeQuote(request, { transaction: "newest", expectedOutRaw: "120000000" })),
    );
    await pass(15_000);
    expect(rows()["You get about"]).toBe("120 JUP");
    click("Confirm buy");
    await pass(0);
    expect(auth.calls.signed.map((signed) => signed.transaction)).toEqual(["newest"]);
  });

  test("a paused price can't be confirmed until it's refreshed", async () => {
    await review();
    await pass(80_000, 500);
    expect(screen.getByText("The price is paused.")).toBeDefined();
    noButton("Confirm buy");
    expect(rows()).toEqual({});
    click("Refresh price");
    await pass(1_000);
    expect(button("Confirm buy")).toBeDefined();
  });

  test("a price that can't be given says why, without Confirm", async () => {
    const { api } = await review();
    api.setQuotes(() => errorResponse(502, "QUOTE_UNAVAILABLE"));
    await pass(21_000, 500);
    expect(screen.getByText("Fake QUOTE_UNAVAILABLE.")).toBeDefined();
    noButton("Confirm buy");
    expect(button("Try again")).toBeDefined();
    expect(button("Back")).toBeDefined();
  });

  test("a price that comes back doesn't confirm an old press either", async () => {
    const { auth } = await review();
    await pass(80_000, 500);
    click("Refresh price");
    while (screen.queryByRole("button", { name: "Confirm buy" }) === null) {
      await pass(0);
    }
    click("Confirm buy");
    await pass(100);
    expect(auth.calls.signed).toEqual([]);
  });

  test("a press right after the numbers changed doesn't confirm", async () => {
    const { api, auth } = await review();
    api.setQuotes((request) => Response.json(fakeQuote(request, { expectedOutRaw: "90000000" })));
    while (rows()["You get about"] !== "90 JUP") {
      await pass(50);
    }
    click("Confirm buy");
    await pass(600);
    expect(auth.calls.signed).toEqual([]);
    click("Confirm buy");
    await pass(0);
    expect(auth.calls.signed).toHaveLength(1);
  });

  test("the swap provider's own fee is a cost too", async () => {
    const { api } = await tokenPage();
    api.setQuotes((request) => Response.json(fakeQuote(request, { providerFeeBps: 20 })));
    type("100");
    await pass(1_000);
    click("Review buy");
    expect(rows()["Swap provider's fee"]).toBe("0.2%");
    await pass(600);
    click("Confirm buy");
    await pass(0);
    api.setTrade({ status: "confirmed" });
    await pass(2_000);
    expect(rows()["Swap provider's fee"]).toBe("0.2%");
  });

  test("the warnings come along", async () => {
    const { api } = await tokenPage();
    api.setQuotes((request) => Response.json(fakeQuote(request, { priceImpactBps: 240 })));
    type("100");
    await pass(1_000);
    click("Review buy");
    expect(screen.getByText("This trade moves the price by 2.4%.")).toBeDefined();
  });

  test("turning the tablet keeps it open", async () => {
    await review("buy", { width: 820 });
    setScreenWidth(1280);
    await pass(600);
    expect(heading("Review your buy")).toBeDefined();
    expect(button("Confirm buy")).toBeDefined();
  });

  test("closing the sheet leaves it", async () => {
    await review("buy", { width: 390 });
    click("Close");
    click("Buy");
    await pass(200);
    expect(amount().value).toBe("100");
  });

  test("signing out leaves it", async () => {
    const { auth } = await review();
    auth.setState({ status: "signed-out" });
    await pass(0);
    expect(button("Sign in to buy")).toBeDefined();
    noButton("Confirm buy");
    // The next person here may be someone else.
    auth.setState({ status: "signed-in" });
    await pass(1_000);
    expect(button("Review buy")).toBeDefined();
    noButton("Confirm buy");
  });
});

describe("while it runs", () => {
  const status = () => {
    const panel = within(screen.getByRole("complementary", { name: "Trade JUP" }));
    return within(panel.getByRole("status")).getByRole("heading").textContent;
  };

  test("each step says what's happening", async () => {
    const page = await review();
    let sign = (_: string) => {};
    page.auth.setSign(
      () =>
        new Promise((resolve) => {
          sign = resolve;
        }),
    );
    let answer = (_: Response) => {};
    page.api.setSubmits(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    click("Confirm buy");
    await pass(0);
    expect(status()).toBe("Signing in your wallet…");
    expect(document.activeElement).toBe(heading("Signing in your wallet…"));
    expect(rows()).toEqual({ "You pay": "$100.00", "You get about": "122.99 JUP" });

    sign("signed");
    await pass(0);
    expect(status()).toBe("Sending your trade…");

    page.api.setTradeFail(true);
    answer(errorResponse(500, "INTERNAL"));
    await pass(0);
    expect(status()).toBe("We lost the connection. We're checking if your trade went through.");
    expect(screen.queryByRole("button", { name: /again|Done/ })).toBeNull();

    page.api.setTradeFail(false);
    page.api.setTrade({ status: "submitted", signature: FAKE_SIGNATURE });
    await pass(2_000);
    expect(status()).toBe("Waiting for Solana to confirm…");
    expect(screen.getByText("You don't have to wait here. The trade goes on.")).toBeDefined();
    expect(screen.queryByRole("link", { name: /^View on explorer/ })).toBeNull();

    await pass(61_000, 500);
    expect(status()).toBe("This takes longer than usual. We're still checking.");
    expect(screen.getByRole("link", { name: /^View on explorer/ }).getAttribute("href")).toBe(
      EXPLORER,
    );
    // The keyboard's place stays on the words as they change.
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: /^This takes/ }));
  });

  test("no new price is asked for", async () => {
    const { api } = await confirmed();
    const before = api.quoteRequests.length;
    await pass(30_000, 500);
    expect(api.quoteRequests).toHaveLength(before);
  });

  test("another token says to wait, in place of Review", async () => {
    const { api, router } = await confirmed();
    await act(() => router.navigate({ to: "/token/$mint", params: { mint: BONK } }));
    await pass(500);
    type("100");
    await pass(1_000);
    const words = "Your JUP trade isn't done yet. You can make the next one after it.";
    expect(screen.getByText(words)).toBeDefined();
    noButton("Review buy");
    api.setTrade({ status: "confirmed" });
    await pass(2_000);
    expect(screen.queryByText(words)).toBeNull();
    expect(button("Review buy")).toBeDefined();
  });

  test("closing the sheet keeps the trade, and opening it shows where it stands", async () => {
    const { api } = await confirmed("buy", { width: 390 });
    click("Close");
    expect(screen.queryByText("Waiting for Solana to confirm…")).toBeNull();
    // Opened on the other side: it's still the same trade.
    click("Sell");
    expect(heading("Waiting for Solana to confirm…")).toBeDefined();
    api.setTrade({ status: "confirmed" });
    await pass(2_000);
    expect(heading("Bought about 122.99 JUP")).toBeDefined();
  });

  test("another page and back: it's still there, and the keyboard's place isn't taken", async () => {
    const { router } = await confirmed();
    await act(() => router.navigate({ to: "/explore" }));
    await pass(200);
    await act(() => router.navigate({ to: "/token/$mint", params: { mint: JUP } }));
    await pass(200);
    const words = heading("Waiting for Solana to confirm…");
    expect(document.activeElement).not.toBe(words);
  });
});

describe("the receipt", () => {
  test("a buy", async () => {
    const { api } = await confirmed();
    api.setTrade({ status: "confirmed" });
    await pass(2_000);
    expect(heading("Bought about 122.99 JUP")).toBeDefined();
    expect(rows()).toEqual({
      "You paid": "$100.00",
      Price: "$0.8123",
      "Platform fee (0.1%)": "$0.10",
      "Network fee, at most": "Less than $0.01",
      Time: expect.stringMatching(/\d/),
    });
    expect(screen.getByText("The exact amount is on the explorer.")).toBeDefined();
    const link = screen.getByRole("link", { name: "View on explorer (opens in a new tab)" });
    expect([link.getAttribute("href"), link.getAttribute("target")]).toEqual([EXPLORER, "_blank"]);
    expect(link.getAttribute("rel")).toBe("noreferrer");
  });

  test("a sell", async () => {
    const { api } = await confirmed("sell");
    api.setTrade({ status: "confirmed" });
    await pass(2_000);
    expect(heading("Sold 50 JUP")).toBeDefined();
    expect(rows()).toMatchObject({ "You got about": "$122.89" });
  });

  test("Done clears the amount", async () => {
    const { api } = await confirmed();
    api.setTrade({ status: "confirmed" });
    await pass(2_000);
    click("Done");
    await pass(1_000);
    expect(amount().value).toBe("");
    expect(document.activeElement?.contains(amount())).toBe(true);
    expect((button("Review buy") as HTMLButtonElement).disabled).toBe(true);
  });

  test("closing the sheet is the same as Done", async () => {
    const { api } = await confirmed("buy", { width: 390 });
    api.setTrade({ status: "confirmed" });
    await pass(4_000);
    click("Close");
    click("Buy");
    await pass(200);
    expect(amount().value).toBe("");
  });
});

describe("when it doesn't work", () => {
  type Ending = [string, Partial<SwapStatus>, string[]];
  test.each<Ending>([
    [
      SWAP_FAILURE_MESSAGES.slippage,
      { status: "failed", reason: "slippage", message: SWAP_FAILURE_MESSAGES.slippage },
      ["Try again"],
    ],
    [
      SWAP_FAILURE_MESSAGES.insufficient_sol,
      {
        status: "failed",
        reason: "insufficient_sol",
        message: SWAP_FAILURE_MESSAGES.insufficient_sol,
      },
      ["Add SOL", "Try again"],
    ],
    [
      SWAP_FAILURE_MESSAGES.frozen,
      { status: "failed", reason: "frozen", message: SWAP_FAILURE_MESSAGES.frozen },
      ["Done"],
    ],
    [
      SWAP_FAILURE_MESSAGES.unknown,
      { status: "failed", reason: "unknown", message: SWAP_FAILURE_MESSAGES.unknown },
      ["Try again", "View on explorer (opens in a new tab)"],
    ],
    [SWAP_EXPIRED_MESSAGE, { status: "expired", message: SWAP_EXPIRED_MESSAGE }, ["Try again"]],
    // An app from before a new reason still says what happened.
    [
      "Words for a new reason.",
      { status: "failed", reason: "new" as never, message: "Words for a new reason." },
      ["Try again", "View on explorer (opens in a new tab)"],
    ],
  ])("%s", async (words, trade, actions) => {
    const { api } = await confirmed();
    api.setTrade(trade);
    await pass(2_000);
    expect(heading(words)).toBeDefined();
    expect(rows()).toEqual({});
    const panel = within(screen.getByRole("complementary", { name: "Trade JUP" }));
    const shown = [...panel.queryAllByRole("link"), ...panel.queryAllByRole("button")];
    expect(shown.map((action) => action.textContent).sort()).toEqual([...actions].sort());
  });

  test("an account that didn't load is loaded at the press", async () => {
    const { api, auth } = await review("buy", { meFails: true });
    click("Confirm buy");
    await pass(3_000);
    expect(heading("Your trade wasn't signed, so nothing was sent.")).toBeDefined();
    api.setMeFail(false);
    click("Try again");
    await pass(1_000);
    click("Review buy");
    await pass(600);
    click("Confirm buy");
    await pass(0);
    expect(auth.calls.signed).toHaveLength(1);
    expect(heading("Waiting for Solana to confirm…")).toBeDefined();
  });

  test("signing out while the account loads signs nothing", async () => {
    const { api, auth } = await review("buy", { meFails: true });
    api.setMeFail(false);
    click("Confirm buy");
    auth.setState({ status: "signed-out" });
    await pass(1_000);
    expect(auth.calls.signed).toEqual([]);
  });

  test("the wallet didn't sign", async () => {
    const { auth } = await review();
    auth.setSign(() => Promise.reject(new Error("fake: refused")));
    click("Confirm buy");
    await pass(0);
    expect(heading("Your trade wasn't signed, so nothing was sent.")).toBeDefined();
    expect(button("Try again")).toBeDefined();
  });

  test("it never arrived", async () => {
    const { api } = await review();
    api.setSubmits(() => Promise.reject(new TypeError("Failed to fetch")));
    click("Confirm buy");
    await pass(28_000, 500);
    expect(heading("Your trade didn't reach us, so nothing was sent.")).toBeDefined();
    expect(button("Try again")).toBeDefined();
  });

  test("a refusal is in the API's words", async () => {
    const { api } = await review();
    api.setSubmits(() => errorResponse(400, "TX_TAMPERED"));
    click("Confirm buy");
    await pass(0);
    expect(heading("Fake TX_TAMPERED.")).toBeDefined();
    expect(button("Try again")).toBeDefined();
  });

  test("a price that expired goes back to the review, with a new price", async () => {
    const { api, auth } = await review();
    api.setSubmits(() => errorResponse(409, "QUOTE_EXPIRED"));
    click("Confirm buy");
    await pass(0);
    expect(heading(ERRORS.QUOTE_EXPIRED.message)).toBeDefined();
    api.setSubmits((_, take) => take());
    click("Review again");
    await pass(1_500);
    expect(heading("Review your buy")).toBeDefined();
    click("Confirm buy");
    await pass(0);
    expect(auth.calls.signed.map((signed) => signed.transaction)).toEqual(["price-1", "price-2"]);
  });

  // The API answers a used price with the old trade: confirming it again would show "Bought"
  // without a second buy.
  test("Try again keeps the amount, asks for a new price, and sends nothing by itself", async () => {
    const { api, auth } = await confirmed();
    api.setTrade({ status: "expired", message: SWAP_EXPIRED_MESSAGE });
    await pass(2_000);
    click("Try again");
    expect(amount().value).toBe("100");
    expect((button("Review buy") as HTMLButtonElement).disabled).toBe(true);
    await pass(1_000);
    expect(api.submits).toHaveLength(1);
    api.setTrade({ status: "built", message: null });
    click("Review buy");
    await pass(600);
    click("Confirm buy");
    await pass(0);
    expect(auth.calls.signed.map((signed) => signed.transaction)).toEqual(["price-1", "price-2"]);
    expect(new Set(api.submits.map((submit) => submit.id)).size).toBe(2);
  });

  test("a used price is gone, even when the next one was loading at the press", async () => {
    const { api, auth } = await review();
    api.setQuotes(() => new Promise<Response>(() => {}));
    while (api.quoteRequests.length === 1) {
      await pass(50);
    }
    click("Confirm buy");
    await pass(0);
    api.setTrade({ status: "expired", message: SWAP_EXPIRED_MESSAGE });
    await pass(2_000);
    api.setQuotes((request) => Response.json(fakeQuote(request, { transaction: "newest" })));
    click("Try again");
    expect((button("Review buy") as HTMLButtonElement).disabled).toBe(true);
    await pass(1_000);
    api.setTrade({ status: "built", message: null });
    click("Review buy");
    await pass(600);
    click("Confirm buy");
    await pass(0);
    expect(auth.calls.signed.map((signed) => signed.transaction)).toEqual(["price-1", "newest"]);
  });

  test("Try again after a long wait still gets a price", async () => {
    const { api } = await confirmed();
    await pass(70_000, 500);
    api.setTrade({ status: "expired", message: SWAP_EXPIRED_MESSAGE });
    await pass(2_000);
    click("Try again");
    await pass(1_000);
    expect(screen.getByText(/^You get about/)).toBeDefined();
  });

  test("Try again is about the same trade, whichever button opened the sheet", async () => {
    const { api } = await confirmed("buy", { width: 390 });
    click("Close");
    click("Sell");
    api.setTrade({ status: "expired", message: SWAP_EXPIRED_MESSAGE });
    await pass(2_000);
    click("Try again");
    expect(screen.getByLabelText("Amount in dollars")).toBe(amount());
    expect(amount().value).toBe("100");
  });

  test("closing the sheet in the moment it ends doesn't lose what happened", async () => {
    const { api } = await confirmed("buy", { width: 390 });
    api.setTrade({ status: "expired", message: SWAP_EXPIRED_MESSAGE });
    while (screen.queryByRole("heading", { name: SWAP_EXPIRED_MESSAGE }) === null) {
      await pass(50);
    }
    click("Close");
    await pass(5_000);
    click("Buy");
    expect(heading(SWAP_EXPIRED_MESSAGE)).toBeDefined();
    await pass(1_100);
    click("Close");
    click("Buy");
    expect(amount().value).toBe("100");
  });

  test("closing the sheet puts it away, and keeps the amount", async () => {
    const { api } = await confirmed("buy", { width: 390 });
    api.setTrade({ status: "expired", message: SWAP_EXPIRED_MESSAGE });
    await pass(4_000);
    click("Close");
    click("Buy");
    await pass(200);
    expect(amount().value).toBe("100");
  });
});
