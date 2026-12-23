import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import { SWAP_EXPIRED_MESSAGE, SWAP_FAILURE_MESSAGES } from "@repo/shared";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { pass } from "../../test/fake-clock";
import { setScreenWidth } from "../../test/screen";
import { tokenQueryKey } from "../tokens/query-keys";

// First: it stands in for the chart, which draws on a canvas that the test page doesn't have.
const { JUP, BONK, noButton, click, heading, amount, confirmed } = await import(
  "../../test/trade-screen"
);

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

type Page = Awaited<ReturnType<typeof confirmed>>;
const FAILED = {
  status: "failed",
  reason: "slippage",
  message: SWAP_FAILURE_MESSAGES.slippage,
} as const;

/** What a screen reader hears about the trade, wherever it's said. */
const said = () =>
  screen
    .queryAllByRole("status")
    .map((region) => region.textContent ?? "")
    .filter((words) => /JUP|Solana|slippage/.test(words));
const view = () => screen.queryByRole("link", { name: "View your JUP trade" });

async function explore({ router }: Page) {
  await act(() => router.navigate({ to: "/explore" }));
  await pass(200);
}

async function tokenPageOf({ router }: Page, mint: string) {
  await act(() => router.navigate({ to: "/token/$mint", params: { mint } }));
  await pass(200);
}

async function pressView() {
  fireEvent.click(view() as HTMLElement);
  await pass(200);
}

describe("on another page", () => {
  test("it says that a trade is on its way, then how it ended", async () => {
    const page = await confirmed();
    expect(view()).toBeNull();
    await explore(page);
    expect(said()).toEqual(["Buying JUP…"]);
    expect(view()).not.toBeNull();
    noButton("Close");
    page.api.setTrade({ status: "confirmed" });
    await pass(2_000);
    expect(said()).toEqual(["Bought about 122.99 JUP"]);
    await pass(60_000, 500);
    expect(said()).toEqual(["Bought about 122.99 JUP"]);
  });

  test("a sell", async () => {
    const page = await confirmed("sell");
    await explore(page);
    expect(said()).toEqual(["Selling JUP…"]);
    page.api.setTrade({ status: "confirmed" });
    await pass(2_000);
    expect(said()).toEqual(["Sold 50 JUP"]);
  });

  test.each([
    ["failed", FAILED],
    ["expired", { status: "expired", message: SWAP_EXPIRED_MESSAGE } as const],
  ])("a trade that %s", async (_, trade) => {
    const page = await confirmed();
    await explore(page);
    page.api.setTrade(trade);
    await pass(2_000);
    expect(said()).toEqual(["Your JUP trade didn't go through."]);
  });

  test("another token's page says it too", async () => {
    const page = await confirmed();
    await tokenPageOf(page, BONK);
    expect(said()).toEqual(["Buying JUP…"]);
  });

  test("Close puts it away, and the keyboard's place goes to the page", async () => {
    const page = await confirmed();
    await explore(page);
    page.api.setTrade({ status: "confirmed" });
    await pass(2_000);
    click("Close");
    expect(said()).toEqual([]);
    expect(view()).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("main"));
  });

  test("signing out puts it away", async () => {
    const page = await confirmed();
    await explore(page);
    page.auth.setState({ status: "signed-out" });
    await pass(0);
    expect(said()).toEqual([]);
  });
});

describe("View", () => {
  test("opens the trade's page, with the keyboard's place on the trade", async () => {
    const page = await confirmed();
    await explore(page);
    page.api.setTrade(FAILED);
    await pass(2_000);
    await pressView();
    expect(page.router.state.location.pathname).toBe(`/token/${JUP}`);
    expect(document.activeElement).toBe(heading(FAILED.message));
    expect(said()).toEqual([FAILED.message]);
    expect(view()).toBeNull();
  });

  test("opens the sheet on a phone", async () => {
    const page = await confirmed("buy", { width: 390 });
    click("Close");
    await explore(page);
    await pressView();
    expect(heading("Waiting for Solana to confirm…")).toBeDefined();
    expect(view()).toBeNull();
    // Only once: after closing it, the page opens as usual.
    click("Close");
    await explore(page);
    await tokenPageOf(page, JUP);
    expect(screen.queryByRole("heading", { name: "Waiting for Solana to confirm…" })).toBeNull();
  });
});

describe("on the trade's own page", () => {
  test("a closed sheet shows it, an open one doesn't", async () => {
    await confirmed("buy", { width: 390 });
    expect(view()).toBeNull();
    click("Close");
    expect(said()).toEqual(["Buying JUP…"]);
    await pressView();
    expect(heading("Waiting for Solana to confirm…")).toBeDefined();
    expect(view()).toBeNull();
  });

  test("Close puts a bought amount away too", async () => {
    const { api } = await confirmed("buy", { width: 390 });
    click("Close");
    api.setTrade({ status: "confirmed" });
    await pass(2_000);
    click("Close");
    click("Buy");
    await pass(200);
    expect(amount().value).toBe("");
  });

  test("the trade stays there when the token can't be traded any more", async () => {
    const page = await confirmed();
    await explore(page);
    page.queryClient.setQueryData(tokenQueryKey(JUP), (token: object) => ({
      ...token,
      isListed: false,
    }));
    page.api.setTokenFail(true);
    await pressView();
    expect(heading("Waiting for Solana to confirm…")).toBeDefined();
  });
});

describe("a result", () => {
  test("that was read isn't said again on the next page", async () => {
    const page = await confirmed();
    page.api.setTrade({ status: "confirmed" });
    await pass(4_000);
    await explore(page);
    expect(said()).toEqual([]);
  });

  test("that just came is said on the next page", async () => {
    const page = await confirmed();
    page.api.setTrade({ status: "confirmed" });
    while (screen.queryByRole("heading", { name: "Bought about 122.99 JUP" }) === null) {
      await pass(50);
    }
    await explore(page);
    expect(said()).toEqual(["Bought about 122.99 JUP"]);
  });

  test("is still there after turning the tablet", async () => {
    const { api } = await confirmed("buy", { width: 820 });
    api.setTrade({ status: "confirmed" });
    await pass(4_000);
    setScreenWidth(1280);
    await pass(200);
    expect(heading("Bought about 122.99 JUP")).toBeDefined();
  });
});
