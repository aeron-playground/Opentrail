// A token's page with a trade at any step, for the tests of the trade screens.
import { expect } from "bun:test";
import { fireEvent, screen } from "@testing-library/react";
import { pass } from "./fake-clock";
import { setScreenWidth } from "./screen";

// The chart draws on a canvas, which the test page doesn't have.
await import("./fake-chart");

const { createFakeApi, fakeQuote } = await import("./fake-api");
type ApiOptions = NonNullable<Parameters<typeof createFakeApi>[0]>;
const { createFakeAuth } = await import("./fake-auth");
const { renderRoute } = await import("./render-route");

export const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
export const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const FUNDED = { usdc: 412_083_412n, sol: 20_000_000n, tokens: { [JUP]: 1_204_500_000n } };

export const button = (name: string) => screen.getByRole("button", { name });
export const noButton = (name: string) => expect(screen.queryByRole("button", { name })).toBeNull();
export const click = (name: string) => fireEvent.click(button(name));
export const heading = (name: string) => screen.getByRole("heading", { name });
export const amount = () => screen.getByRole("textbox", { name: /^Amount/ }) as HTMLInputElement;
export const type = (text: string) => fireEvent.change(amount(), { target: { value: text } });
export const rows = () =>
  Object.fromEntries(
    [...document.querySelectorAll("dl > div")].map((row) => [
      row.querySelector("dt")?.textContent,
      row.querySelector("dd")?.textContent,
    ]),
  );

/** Every price has its own transaction, so a test can tell which one was signed. */
export async function tokenPage({
  width = 1280,
  signedIn = true,
  meFails = false,
  sol = FUNDED.sol,
  jup = FUNDED.tokens[JUP] ?? 0n,
  ...options
}: {
  width?: number;
  signedIn?: boolean;
  meFails?: boolean;
  sol?: bigint;
  jup?: bigint;
} & Pick<ApiOptions, "details" | "tradingPaused" | "statusFails" | "balancesFail"> = {}) {
  setScreenWidth(width);
  const auth = createFakeAuth({ status: signedIn ? "signed-in" : "signed-out" });
  const api = createFakeApi({
    balances: { ...FUNDED, sol, tokens: { [JUP]: jup } },
    meFails,
    ...options,
  });
  api.setQuotes((request) =>
    Response.json(fakeQuote(request, { transaction: `price-${api.quoteRequests.length}` })),
  );
  const app = await renderRoute(`/token/${JUP}`, { auth, api });
  await pass(500);
  return { ...app, auth, api };
}

/** On the review, past the moment in which Confirm ignores presses. */
export async function review(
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

export async function confirmed(side: "buy" | "sell" = "buy", options: { width?: number } = {}) {
  const page = await review(side, options);
  click(`Confirm ${side}`);
  await pass(0);
  return page;
}
