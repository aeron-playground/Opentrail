import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import { ERRORS } from "@repo/shared";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { pass } from "../../test/fake-clock";
import { setScreenWidth } from "../../test/screen";
import { BALANCES_QUERY_KEY } from "../wallet/query-keys";

// The chart draws on a canvas, which the test page doesn't have.
await import("../../test/fake-chart");

const { createFakeApi, errorResponse, fakeQuote, FAKE_TOKENS } = await import(
  "../../test/fake-api"
);
const { createFakeAuth } = await import("../../test/fake-auth");
const { renderRoute } = await import("../../test/render-route");

const SOL = "So11111111111111111111111111111111111111112";
const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const FUNDED = { usdc: 412_083_412n, sol: 20_000_000n, tokens: { [JUP]: 1_204_500_000n } };

afterEach(() => setScreenWidth(1024));

type Options = Parameters<typeof createFakeApi>[0];

async function tokenPage({
  mint = JUP,
  width = 1280,
  auth = createFakeAuth({ status: "signed-in" }),
  ...options
}: { mint?: string; width?: number; auth?: ReturnType<typeof createFakeAuth> } & Options = {}) {
  setScreenWidth(width);
  const api = createFakeApi({ balances: FUNDED, ...options });
  const rendered = await renderRoute(`/token/${mint}`, { auth, api });
  await screen.findByRole("heading", { level: 1 });
  return { ...rendered, api, user: userEvent.setup() };
}

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const wait = (ms: number) => act(() => Bun.sleep(ms));
// The page's own menu has an "Add funds" link too.
const panel = () => within(screen.getByRole("complementary", { name: /^Trade/ }));
const amount = () => screen.getByRole("textbox", { name: /^Amount/ }) as HTMLInputElement;
const paths = (api: ReturnType<typeof createFakeApi>) =>
  api.requests.map((request) => new URL(request.url).pathname);

describe("what the person sees", () => {
  test("signed out: the inputs, and a way to sign in that keeps the amount", async () => {
    const auth = createFakeAuth({ status: "signed-out" });
    const { api, user } = await tokenPage({ auth });
    await user.type(amount(), "25");
    await user.click(button("Sign in to buy"));
    expect(await screen.findByLabelText("Email")).toBeDefined();
    expect(paths(api)).not.toContain("/v1/me/balances");

    await user.click(button("Sell"));
    expect(button("Sign in to sell")).toBeDefined();
    await user.click(button("Buy"));
    await user.type(amount(), "25");
    auth.setState({ status: "signed-in" });
    expect(await screen.findByText(/^You get about/)).toBeDefined();
    expect(amount().value).toBe("25");
    expect(screen.queryByRole("button", { name: /^Sign in to/ })).toBeNull();
  });

  test("says when sign-in doesn't work here", async () => {
    await tokenPage({ auth: createFakeAuth({ status: "unavailable" }) });
    expect(screen.getByText(/^Sign-in isn't available right now/)).toBeDefined();
  });

  test("a buy: dollars, four quick amounts, and the USDC there is", async () => {
    const { user } = await tokenPage();
    expect(await screen.findByText("Available $412.08")).toBeDefined();
    expect(button("Buy").getAttribute("aria-pressed")).toBe("true");
    for (const [chip, text] of [
      ["$10", "10"],
      ["$50", "50"],
      ["$100", "100"],
      ["Max", "412.08"],
    ] as const) {
      await user.click(button(chip));
      expect(amount().value).toBe(text);
    }
  });

  test("a sell: tokens, three shares, and every last unit at 100%", async () => {
    const { api, user } = await tokenPage({
      balances: { ...FUNDED, tokens: { [JUP]: 1_204_500_001n } },
    });
    await user.click(button("Sell"));
    expect(await screen.findByText("Available 1,204.5 JUP")).toBeDefined();
    await user.click(button("25%"));
    expect(amount().value).toBe("301.125");
    await user.click(button("50%"));
    expect(amount().value).toBe("602.25");
    await user.click(button("100%"));
    expect(amount().value).toBe("1204.500001");
    await waitFor(() => expect(api.quoteRequests.at(-1)?.amountRaw).toBe("1204500001"));
  });

  test("selling SOL keeps some back, and says so", async () => {
    const { user } = await tokenPage({ mint: SOL });
    await user.click(button("Sell"));
    expect(await screen.findByText("Available 0.01 SOL")).toBeDefined();
    expect(screen.getByText("0.01 SOL stays in your wallet for network fees.")).toBeDefined();
    await user.click(button("100%"));
    expect(amount().value).toBe("0.01");
  });

  test("with less SOL than that, it doesn't claim to keep it", async () => {
    const { user } = await tokenPage({ mint: SOL, balances: { ...FUNDED, sol: 7_000_000n } });
    await user.click(button("Sell"));
    expect(await screen.findByText("Available 0 SOL")).toBeDefined();
    expect(screen.queryByText(/stays in your wallet/)).toBeNull();
  });

  test("a quick amount that would be zero can't be pressed", async () => {
    const { user } = await tokenPage({
      balances: { ...FUNDED, usdc: 9_000n, tokens: { [JUP]: 1n } },
    });
    await screen.findByText("Available $0.00");
    const disabled = (name: string) => (button(name) as HTMLButtonElement).disabled;
    expect(disabled("Max")).toBe(true);
    await user.click(button("Sell"));
    expect([disabled("25%"), disabled("50%"), disabled("100%")]).toEqual([true, true, false]);
  });

  test("signing out takes the balance off the screen at once", async () => {
    const auth = createFakeAuth({ status: "signed-in" });
    await tokenPage({ auth });
    await screen.findByText("Available $412.08");
    auth.setState({ status: "signed-out" });
    expect(screen.queryByText(/^Available/)).toBeNull();
    expect(button("Sign in to buy")).toBeDefined();
  });

  test("USDC itself can't be traded: it's what people pay with", async () => {
    const usdc = {
      ...(FAKE_TOKENS[0] as (typeof FAKE_TOKENS)[number]),
      mint: USDC,
      symbol: "USDC",
    };
    await tokenPage({ mint: USDC, tokens: [...FAKE_TOKENS, usdc] });
    expect(screen.getByText(ERRORS.TOKEN_NOT_SUPPORTED.message)).toBeDefined();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  test("a ready price: what you get, and the least you get", async () => {
    const { user } = await tokenPage();
    await user.type(amount(), "100");
    expect(await screen.findByText("You get about 122.99 JUP")).toBeDefined();
    expect(screen.getByText("(at least 122.37)")).toBeDefined();
  });

  test("never promises more than there is: both amounts are rounded down", async () => {
    const { api, user } = await tokenPage({
      balances: { ...FUNDED, tokens: { [JUP]: 1_999_999_999n } },
    });
    api.setQuotes((request) => Response.json(fakeQuote(request, { minOutRaw: "122375600" })));
    await user.type(amount(), "100");
    expect(await screen.findByText("(at least 122.375)")).toBeDefined();
    await user.click(button("Sell"));
    expect(screen.getByText("Available 1,999.99 JUP")).toBeDefined();
  });

  test("a sell's price is in dollars, after the fee", async () => {
    const { api, user } = await tokenPage();
    api.setQuotes((request) =>
      Response.json(
        fakeQuote(request, {
          expectedOutRaw: "50259999",
          minOutRaw: "50009999",
          feeUsdcMicro: "50000",
        }),
      ),
    );
    await user.click(button("Sell"));
    await user.type(amount(), "100");
    expect(await screen.findByText("You get about $50.20")).toBeDefined();
    expect(screen.getByText("(at least $49.95)")).toBeDefined();
  });

  test("switching side clears the amount: dollars never turn into tokens", async () => {
    const { user } = await tokenPage();
    await user.type(amount(), "100");
    await user.click(button("Sell"));
    expect(amount().value).toBe("");
    // Pressing the side that's already chosen changes nothing.
    await user.type(amount(), "3");
    await user.click(button("Sell"));
    expect(amount().value).toBe("3");
  });

  test.each<[string, string]>([
    ["high risk", "safety"],
    ["no longer listed", "listing"],
  ])("a token that is %s can't be traded", async (_, kind) => {
    const changes =
      kind === "safety" ? { safety: { level: "high_risk", note: null } } : { isListed: false };
    const { api } = await tokenPage({ details: { [JUP]: changes } });
    expect(screen.getByText(ERRORS.TOKEN_NOT_SUPPORTED.message)).toBeDefined();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(paths(api)).not.toContain("/v1/me/balances");
  });
});

describe("what stops a trade", () => {
  test.each([
    ["0.5", "The minimum trade is $1."],
    ["500", "You don't have enough USDC."],
    ["1,000", "Enter a number, such as 1000 or 0.5."],
    ["abc", "Enter a number, such as 1000 or 0.5."],
    ["1.2345678", "Use at most 6 decimals."],
  ])("typing %s says so, and asks for no price", async (text, message) => {
    const { api, user } = await tokenPage();
    await screen.findByText("Available $412.08");
    await user.type(amount(), text);
    expect(screen.getByText(message)).toBeDefined();
    expect(amount().getAttribute("aria-invalid")).toBe("true");
    await wait(500);
    expect(api.quoteRequests).toHaveLength(0);
  });

  test("not enough USDC links to Add funds; a sell only names the token", async () => {
    const { user } = await tokenPage();
    await screen.findByText("Available $412.08");
    await user.type(amount(), "500");
    expect(panel().getByRole("link", { name: "Add funds" }).getAttribute("href")).toBe("/deposit");
    await user.click(button("Sell"));
    await user.type(amount(), "9999");
    expect(screen.getByText("You don't have enough JUP.")).toBeDefined();
    expect(panel().queryByRole("link", { name: "Add funds" })).toBeNull();
  });

  test("no SOL for the network fee: said before an amount is typed, and before anything else", async () => {
    const { user } = await tokenPage({ balances: { ...FUNDED, sol: 4_999_999n } });
    const missing = "Add a little SOL to pay network fees.";
    await screen.findByText("Available $412.08");
    expect(screen.getByText(missing)).toBeDefined();
    expect(screen.getByRole("link", { name: "Add SOL" }).getAttribute("href")).toBe("/deposit");
    await user.type(amount(), "9999");
    expect(screen.getByText(missing)).toBeDefined();
    expect(amount().getAttribute("aria-invalid")).toBe("false");
  });

  test("nothing is said about SOL while the balance isn't known", async () => {
    await tokenPage({ balances: {}, balancesFail: true });
    expect(await screen.findByText("We couldn't check your balance. Try again.")).toBeDefined();
    expect(screen.queryByText("Add a little SOL to pay network fees.")).toBeNull();
  });

  test("just enough SOL is enough", async () => {
    await tokenPage({ balances: { ...FUNDED, sol: 5_000_000n } });
    await screen.findByText("Available $412.08");
    expect(screen.queryByText("Add a little SOL to pay network fees.")).toBeNull();
  });

  test("a low SOL balance is told with the price, and doesn't stop the trade", async () => {
    const { user } = await tokenPage({ balances: { ...FUNDED, sol: 7_000_000n } });
    await screen.findByText("Available $412.08");
    const low = "You have 0.007 SOL left for network fees. Add some soon.";
    expect(screen.queryByText(low)).toBeNull();
    await user.type(amount(), "10");
    expect(await screen.findByText(low)).toBeDefined();
    expect((button("Review buy") as HTMLButtonElement).disabled).toBe(false);
  });

  test("a warning needs a balance that was just checked", async () => {
    const { api, user, queryClient } = await tokenPage({
      balances: { ...FUNDED, sol: 7_000_000n },
    });
    await user.type(amount(), "10");
    expect(await screen.findByText(/^You have 0.007 SOL left/)).toBeDefined();
    api.setBalancesFail(true);
    await act(() => queryClient.refetchQueries({ queryKey: BALANCES_QUERY_KEY }));
    expect(await screen.findByText(/this may be out of date/)).toBeDefined();
    expect(screen.queryByText(/^You have 0.007 SOL left/)).toBeNull();
  });

  test("a balance that can't load says so, and tries again", async () => {
    const { api, user } = await tokenPage({ balancesFail: true });
    expect(await screen.findByText("We couldn't check your balance. Try again.")).toBeDefined();
    expect((button("Max") as HTMLButtonElement).disabled).toBe(true);
    api.setBalancesFail(false);
    await user.click(button("Try again"));
    expect(await screen.findByText("Available $412.08", {}, { timeout: 2_000 })).toBeDefined();
  });

  test("a price that can't be given shows the API's own words, and tries again", async () => {
    const { api, user } = await tokenPage();
    api.setQuotes(() => errorResponse(503, "QUOTE_BUSY"));
    await user.type(amount(), "10");
    expect(await screen.findByText("Fake QUOTE_BUSY.")).toBeDefined();
    api.setQuotes((request) => Response.json(fakeQuote(request)));
    await user.click(button("Try again"));
    // The button is gone, so the keyboard's place moves to the answer, not to the top of the page.
    expect(document.activeElement).toBe(screen.getByRole("region", { name: "What you get" }));
    expect(await screen.findByText(/^You get about/)).toBeDefined();
    expect(api.quoteRequests).toHaveLength(2);
  });

  test("a trade that moves the price too much suggests a smaller one, not another try", async () => {
    const { api, user } = await tokenPage();
    api.setQuotes(() => errorResponse(400, "PRICE_IMPACT_TOO_HIGH"));
    await user.type(amount(), "10");
    expect(
      await screen.findByText("Fake PRICE_IMPACT_TOO_HIGH. Try a smaller amount."),
    ).toBeDefined();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  test.each([
    ["INSUFFICIENT_SOL_FOR_FEES", "Add SOL"],
    ["INSUFFICIENT_BALANCE", "Add funds"],
    ["AMOUNT_TOO_LARGE", null],
  ])("when the API answers %s, asking again isn't offered", async (code, link) => {
    const { api, user } = await tokenPage();
    api.setQuotes(() => errorResponse(400, code));
    await user.type(amount(), "10");
    expect(await screen.findByText(`Fake ${code}.`)).toBeDefined();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    const links = panel().queryAllByRole("link");
    expect(links.map((item) => item.textContent)).toEqual(link === null ? [] : [link]);
  });

  test("no connection: says what to do, not what broke inside", async () => {
    const { api, user } = await tokenPage();
    api.setQuotes(() => Promise.reject(new TypeError("fetch failed")));
    await user.type(amount(), "10");
    expect(
      await screen.findByText("We couldn't get a price. Check your connection and try again."),
    ).toBeDefined();
  });
});

describe("details", () => {
  const rows = () =>
    Object.fromEntries(
      [...document.querySelectorAll("dl[data-details] > div")].map((row) => [
        row.querySelector("dt")?.textContent,
        row.querySelector("dd")?.textContent,
      ]),
    );

  test("open on request, with every cost", async () => {
    const { user } = await tokenPage();
    await user.type(amount(), "100");
    await screen.findByText(/^You get about/);
    expect(button("Details").getAttribute("aria-expanded")).toBe("false");
    await user.click(button("Details"));
    expect(button("Details").getAttribute("aria-expanded")).toBe("true");
    await waitFor(() =>
      expect(rows()).toMatchObject({
        Price: "$0.8123",
        "Price impact": "0.03%",
        "Platform fee (0.1%)": "$0.10",
        "Network fee": "Less than $0.01",
        Route: "Raydium CLMM",
      }),
    );
    expect(Object.keys(rows())).not.toContain("Swap provider's fee");
    expect(screen.getByText("Not financial advice.")).toBeDefined();
  });

  test("shows the provider's fee only when there is one, and hides ours when it's off", async () => {
    const { api, user } = await tokenPage();
    api.setQuotes((request) =>
      Response.json(fakeQuote(request, { providerFeeBps: 5, feeBps: 0, feeUsdcMicro: "0" })),
    );
    await user.type(amount(), "100");
    await screen.findByText(/^You get about/);
    await user.click(button("Details"));
    expect(rows()["Swap provider's fee"]).toBe("0.05%");
    expect(Object.keys(rows()).join()).not.toContain("Platform fee");
  });

  test("a first buy shows what new token accounts cost, and only then", async () => {
    const { api, user } = await tokenPage();
    api.setQuotes((request) =>
      Response.json(fakeQuote(request, { accountRentLamports: "754475" })),
    );
    await user.type(amount(), "100");
    await screen.findByText(/^You get about/);
    await user.click(button("Details"));
    await waitFor(() => expect(rows()["New token accounts (one time)"]).toBe("$0.09"));
    api.setQuotes((request) => Response.json(fakeQuote(request)));
    await user.click(button("$50"));
    await screen.findByText(/^You get about/);
    await waitFor(() => expect(Object.keys(rows()).join()).not.toContain("New token accounts"));
  });

  test("the network fee is in SOL while SOL has no price", async () => {
    const tokens = FAKE_TOKENS.map((token) =>
      token.mint === SOL ? { ...token, priceUsd: null } : token,
    );
    const { user } = await tokenPage({ tokens });
    await user.type(amount(), "100");
    await screen.findByText(/^You get about/);
    await user.click(button("Details"));
    await waitFor(() => expect(rows()["Network fee"]).toBe("0.000058095 SOL"));
  });

  test("warns in words from 1% price impact, with Details closed", async () => {
    const { api, user } = await tokenPage();
    api.setQuotes((request) => Response.json(fakeQuote(request, { priceImpactBps: 100 })));
    await user.type(amount(), "100");
    expect(await screen.findByText("This trade moves the price by 1%.")).toBeDefined();
    api.setQuotes((request) => Response.json(fakeQuote(request, { priceImpactBps: 99 })));
    await user.click(button("$50"));
    await screen.findByText(/^You get about/);
    expect(screen.queryByText(/^This trade moves the price/)).toBeNull();
  });

  test("slippage: Edit, save, and the next price uses it", async () => {
    const { api, user } = await tokenPage();
    await user.type(amount(), "100");
    await screen.findByText(/^You get about/);
    await user.click(button("Details"));
    expect(screen.queryByText(/^Slippage is above/)).toBeNull();
    await user.click(button("Edit slippage"));
    const field = screen.getByLabelText("Slippage in percent");
    await user.clear(field);
    await user.type(field, "1.5");
    await user.click(button("Save"));
    expect(rows().Slippage).toContain("1.5%");
    expect(document.activeElement).toBe(button("Edit slippage"));
    expect(screen.getByText(/^Slippage is above 1%/)).toBeDefined();
    await waitFor(() => expect(api.quoteRequests.at(-1)?.slippageBps).toBe(150));
  });

  test.each(["0.09", "3.01", "", "abc", "0.555"])("refuses a slippage of %p", async (text) => {
    const { user } = await tokenPage();
    await user.click(button("Details"));
    await user.click(button("Edit slippage"));
    const field = screen.getByLabelText("Slippage in percent");
    await user.clear(field);
    if (text !== "") await user.type(field, text);
    await user.click(button("Save"));
    expect(screen.getByText("Choose between 0.1% and 3%.")).toBeDefined();
    await user.click(button("Cancel"));
    expect(rows().Slippage).toContain("0.5%");
  });
});

describe("for screen readers", () => {
  test("a new price is announced once, without reading the numbers out", async () => {
    const { user } = await tokenPage();
    await user.type(amount(), "100");
    const price = await screen.findByText(/^You get about/);
    expect(price.closest("[aria-live], [role=status], [role=alert]")).toBeNull();
    expect(screen.getByText("Price ready.").closest("[role=status]")).not.toBeNull();
  });

  test("a problem is tied to the field it's about", async () => {
    const { user } = await tokenPage();
    await screen.findByText("Available $412.08");
    await user.type(amount(), "500");
    const described = amount().getAttribute("aria-describedby") ?? "";
    expect(document.getElementById(described)?.textContent).toContain(
      "You don't have enough USDC.",
    );
  });
});

describe("where it is", () => {
  const bar = () => screen.queryByRole("group", { name: "Trade" });

  test("a wide screen shows the panel and no bar", async () => {
    await tokenPage({ width: 1024 });
    await screen.findByText("Available $412.08");
    expect(screen.getByRole("complementary", { name: "Trade JUP" })).toBeDefined();
    expect(bar()).toBeNull();
  });

  test("a phone shows the bar, and Sell opens the sheet on Sell", async () => {
    const { api, user } = await tokenPage({ width: 390 });
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(paths(api)).not.toContain("/v1/me/balances");

    await user.click(within(bar() as HTMLElement).getByRole("button", { name: "Sell" }));
    const sheet = await screen.findByRole("dialog", { name: "Trade JUP" });
    const sell = within(sheet).getByRole("button", { name: "Sell" });
    expect(sell.getAttribute("aria-pressed")).toBe("true");
    expect(await within(sheet).findByText("Available 1,204.5 JUP")).toBeDefined();
  });

  test("closing the sheet stops the requests, and opening it again keeps the amount", async () => {
    const { api, user } = await tokenPage({ width: 390 });
    await user.click(within(bar() as HTMLElement).getByRole("button", { name: "Buy" }));
    await user.type(amount(), "10");
    await user.click(button("Close"));
    await wait(600);
    expect(api.quoteRequests).toHaveLength(0);
    await user.click(within(bar() as HTMLElement).getByRole("button", { name: "Buy" }));
    expect(amount().value).toBe("10");
    expect(await screen.findByText(/^You get about/)).toBeDefined();
  });

  test("turning the tablet keeps the amount and asks for one price", async () => {
    const { api, user } = await tokenPage({ width: 820 });
    await user.click(within(bar() as HTMLElement).getByRole("button", { name: "Buy" }));
    await user.type(amount(), "100");
    await screen.findByText(/^You get about/);

    setScreenWidth(1180);
    expect(screen.getByRole("complementary", { name: "Trade JUP" })).toBeDefined();
    expect(screen.getAllByRole("textbox")).toHaveLength(1);
    expect(amount().value).toBe("100");
    expect(screen.getByText("You get about 122.99 JUP")).toBeDefined();
    await wait(600);
    expect(api.quoteRequests).toHaveLength(1);
  });

  test("an unknown token has neither", async () => {
    await tokenPage({ mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" });
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(bar()).toBeNull();
  });
});

describe("left alone", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    // What still waits must run on this test's clock, or the next tests get stuck.
    cleanup();
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
  });

  test("typing and changing the slippage both keep the price going", async () => {
    await quotedPage();
    await pass(50_000, 500);
    fireEvent.change(amount(), { target: { value: "50" } });
    await pass(45_000, 500);
    expect(screen.getByText(/^You get about/)).toBeDefined();

    fireEvent.click(button("Details"));
    await pass(50_000, 500);
    fireEvent.click(button("Edit slippage"));
    fireEvent.change(screen.getByLabelText("Slippage in percent"), { target: { value: "1" } });
    fireEvent.click(button("Save"));
    await pass(45_000, 500);
    expect(screen.getByText(/^You get about/)).toBeDefined();
  });

  test("a slow sign-in still ends with a price", async () => {
    setScreenWidth(1280);
    const auth = createFakeAuth({ status: "signed-out" });
    await renderRoute(`/token/${JUP}`, { auth, api: createFakeApi({ balances: FUNDED }) });
    await pass(500);
    fireEvent.change(amount(), { target: { value: "100" } });
    await pass(90_000, 1_000);
    auth.setState({ status: "signed-in" });
    await pass(1_000);
    expect(screen.getByText(/^You get about/)).toBeDefined();
  });

  test("a balance that keeps failing doesn't blink, and keeps the keyboard's place", async () => {
    setScreenWidth(1280);
    const auth = createFakeAuth({ status: "signed-in" });
    const api = createFakeApi({ balancesFail: true });
    await renderRoute(`/token/${JUP}`, { auth, api });
    await pass(2_000);
    const again = button("Try again");
    again.focus();
    for (let step = 0; step < 60; step += 1) {
      await pass(400, 200);
      expect(document.activeElement).toBe(again);
    }
  });

  test("says when the balance on the screen may be old, until it's checked again", async () => {
    const { api } = await quotedPage();
    const old = "We couldn't check your balance just now, so this may be out of date.";
    api.setBalancesFail(true);
    await pass(9_000);
    expect(screen.getByText("Available $412.08")).toBeDefined();
    expect(screen.getByText(old)).toBeDefined();
    api.setBalancesFail(false);
    await pass(7_000);
    expect(screen.queryByText(old)).toBeNull();
  });

  async function quotedPage() {
    setScreenWidth(1280);
    const auth = createFakeAuth({ status: "signed-in" });
    const api = createFakeApi({ balances: FUNDED });
    await renderRoute(`/token/${JUP}`, { auth, api });
    await pass(500);
    fireEvent.change(amount(), { target: { value: "100" } });
    await pass(1_000);
    expect(screen.getByText(/^You get about/)).toBeDefined();
    return { api, balanceChecks: () => paths(api).filter((p) => p === "/v1/me/balances").length };
  }

  test("checks the balance every 5 seconds, and stops with the price after a minute", async () => {
    const { api, balanceChecks } = await quotedPage();
    const before = balanceChecks();
    await pass(20_000, 500);
    expect(balanceChecks() - before).toBe(4);

    await pass(60_000, 500);
    expect(screen.getByText("The price is paused.")).toBeDefined();
    expect(screen.queryByText(/^You get about/)).toBeNull();
    const paused = [balanceChecks(), api.quoteRequests.length];
    await pass(60_000, 500);
    expect([balanceChecks(), api.quoteRequests.length]).toEqual(paused);
  });

  test("Refresh price brings back the price, and checks the balance at once", async () => {
    const { api, balanceChecks } = await quotedPage();
    await pass(90_000, 500);
    const checks = balanceChecks();
    const prices = api.quoteRequests.length;
    api.setBalances({ ...FUNDED, usdc: 50_000_000n });
    fireEvent.click(button("Refresh price"));
    expect(document.activeElement).toBe(screen.getByRole("region", { name: "What you get" }));
    await pass(1_000);
    expect(balanceChecks()).toBe(checks + 1);
    expect(api.quoteRequests).toHaveLength(prices + 1);
    // The money left in the meantime.
    expect(screen.getByText("You don't have enough USDC.")).toBeDefined();
  });
});
