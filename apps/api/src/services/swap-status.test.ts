import { describe, expect, test } from "bun:test";
import type { SwapIntent } from "@repo/db";
import { SWAP_EXPIRED_MESSAGE, SWAP_FAILURE_MESSAGES, type SwapFailureReason } from "@repo/shared";
import { TOKEN_PROGRAMS } from "@repo/solana";
import { failureReason, swapStatusView } from "./swap-status";

const JUPITER = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
const SYSTEM = "11111111111111111111111111111111";
// Any program that isn't one we know, such as a pool the route goes through.
const POOL = "PooL111111111111111111111111111111111111111";

const failed = (program: string, code: number) =>
  `Program ${program} failed: custom program error: 0x${code.toString(16)}`;
const custom = (code: number) => ({ InstructionError: [3n, { Custom: BigInt(code) }] });

describe("failureReason", () => {
  test.each<[string, unknown, string[], SwapFailureReason]>([
    ["Jupiter's 6001 is slippage", custom(6001), [failed(JUPITER, 6001)], "slippage"],
    ["another Jupiter error is unknown", custom(6024), [failed(JUPITER, 6024)], "unknown"],
    [
      "a pool's own 6001 isn't slippage, even when Jupiter passes it on",
      custom(6001),
      [failed(POOL, 6001), failed(JUPITER, 6001)],
      "unknown",
    ],
    [
      "a frozen SPL Token account",
      custom(17),
      [failed(TOKEN_PROGRAMS["spl-token"], 17), failed(JUPITER, 17)],
      "frozen",
    ],
    [
      "a frozen Token-2022 account",
      custom(17),
      [failed(TOKEN_PROGRAMS["token-2022"], 17)],
      "frozen",
    ],
    ["a pool's own 17 isn't frozen", custom(17), [failed(POOL, 17)], "unknown"],
    ["too little SOL for an account", custom(1), [failed(SYSTEM, 1)], "insufficient_sol"],
    ["a pool's own 1 isn't about SOL", custom(1), [failed(POOL, 1)], "unknown"],
    [
      "too little SOL left for rent, which no program reports",
      { InsufficientFundsForRent: { account_index: 0n } },
      [],
      "insufficient_sol",
    ],
    ["no logs", custom(6001), [], "unknown"],
    ["logs cut off before the failure", custom(6001), ["Log truncated"], "unknown"],
    [
      "a program that failed without a number",
      { InstructionError: [3n, "ProgramFailedToComplete"] },
      [`Program ${JUPITER} failed: exceeded CUs meter at BPF instruction`],
      "unknown",
    ],
  ])("%s", (_, error, logs, reason) => {
    expect(failureReason({ error, logs })).toBe(reason);
  });
});

describe("swapStatusView", () => {
  const intent = (overrides: Partial<SwapIntent>) =>
    ({ id: "intent-1", signature: null, errorCode: null, ...overrides }) as SwapIntent;

  test.each(["built", "submitted", "confirmed"] as const)("%s has nothing to explain", (status) => {
    expect(swapStatusView(intent({ status, signature: "sig" }))).toEqual({
      id: "intent-1",
      status,
      signature: "sig",
      reason: null,
      message: null,
    });
  });

  test("a failed trade says why, in the shared words", () => {
    expect(swapStatusView(intent({ status: "failed", errorCode: "slippage" }))).toMatchObject({
      reason: "slippage",
      message: SWAP_FAILURE_MESSAGES.slippage,
    });
  });

  test("a failed trade with a code this version doesn't know is unknown", () => {
    expect(swapStatusView(intent({ status: "failed", errorCode: "newer" }))).toMatchObject({
      reason: "unknown",
      message: SWAP_FAILURE_MESSAGES.unknown,
    });
  });

  test("an expired trade says nothing was spent", () => {
    expect(swapStatusView(intent({ status: "expired" }))).toMatchObject({
      reason: null,
      message: SWAP_EXPIRED_MESSAGE,
    });
  });
});
