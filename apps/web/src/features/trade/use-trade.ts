import { SLIPPAGE_BPS, SOL_FEE_RESERVE_LAMPORTS } from "@repo/shared";
import { SOL, USDC } from "@repo/solana";
import { useEffect, useState } from "react";
import { useAuth } from "../auth/auth-context";
import type { TokenDetail } from "../tokens/use-token";
import { BALANCE_POLL_MS, type Balances, useBalances } from "../wallet/use-balances";
import {
  type AmountProblem,
  localDecimalSign,
  parseAmount,
  problemWith,
  type Side,
  spendable,
} from "./amount";
import { useAsked } from "./use-asked";
import { useInUse } from "./use-in-use";
import { QUOTE_TIMING, type QuoteState, useQuote } from "./use-quote";

export type TradeToken = Pick<TokenDetail, "mint" | "symbol" | "decimals">;

export type Trade = {
  side: Side;
  setSide: (side: Side) => void;
  /** The amount as typed: dollars for a buy, tokens for a sell. */
  text: string;
  setText: (text: string) => void;
  slippageBps: number;
  setSlippageBps: (bps: number) => void;
  /** What this side can use; null until the balance is known. */
  spendableRaw: bigint | null;
  /** The SOL in the wallet, which pays network fees; null until it's known. */
  solLamports: bigint | null;
  /** "old": the last check failed, so the balance on the screen is an earlier one. */
  balance: "signed-out" | "loading" | "failed" | "old" | "ready";
  retryBalance: () => void;
  problem: AmountProblem | "needs_sol" | "not_a_number" | "too_many_decimals" | null;
  quote: QuoteState;
  refreshQuote: () => void;
  /** Shows the price of a trade that was refused because it moves the price a lot. */
  acceptImpact: () => void;
  /** The person did something here: the price stays fresh for another minute. */
  touch: () => void;
};

/** One trade being set up. It outlives the form, which moves when the screen turns. */
export function useTrade(token: TradeToken, visible: boolean, sellOnly: boolean): Trade {
  const { status } = useAuth();
  const [side, setSide] = useState<Side>("buy");
  const [text, setText] = useState("");
  // Before anything is drawn: dollars typed for a buy must never turn into tokens.
  if (sellOnly && side === "buy") {
    setSide("sell");
    setText("");
  }
  const [slippageBps, setSlippageBps] = useState<number>(SLIPPAGE_BPS.usual);
  const { inUse, touch: markInUse } = useInUse(QUOTE_TIMING.idleMs);

  const balances = useBalances({
    // SOL is always in the answer.
    mint: token.mint === SOL.mint ? undefined : token.mint,
    pollMs: inUse ? BALANCE_POLL_MS : undefined,
    enabled: visible,
  });
  // cancelRefetch: a request already on its way is enough.
  const checkBalance = () => balances.refetch({ cancelRefetch: false });
  const [askedBalance, askBalance] = useAsked();
  const touch = () => {
    // Back after a pause: the money may have moved since the last check.
    if (!inUse && visible && status === "signed-in") {
      void checkBalance();
    }
    markInUse();
  };
  // Signing in can take longer than a minute, and the person is here now.
  useEffect(() => {
    if (status === "signed-in") {
      markInUse();
    }
  }, [status, markInUse]);
  const held =
    status !== "signed-in" || balances.data === undefined
      ? null
      : heldIn(balances.data, token.mint);
  const spendableRaw = held === null ? null : spendable(side, token.mint, held);

  const decimals = side === "buy" ? USDC.decimals : token.decimals;
  const amountRaw = parseAmount(text, decimals, localDecimalSign());
  const problem = findProblem();

  const { refresh, acceptImpact, ...quote } = useQuote({
    side,
    mint: token.mint,
    amountRaw: visible && held !== null && problem === null && amountRaw !== 0n ? amountRaw : null,
    slippageBps,
    inUse,
  });

  function findProblem(): Trade["problem"] {
    // First, also without an amount: no trade works until this is solved.
    if (held !== null && held.sol < SOL_FEE_RESERVE_LAMPORTS) {
      return "needs_sol";
    }
    if (text.trim() === "" || amountRaw === 0n) {
      return null;
    }
    if (amountRaw === null) {
      return /^\d*[.,]\d+$/.test(text.trim()) && fractionOf(text) > decimals
        ? "too_many_decimals"
        : "not_a_number";
    }
    return spendableRaw === null ? null : problemWith({ side, amountRaw, spendableRaw });
  }

  return {
    side,
    setSide: (next) => {
      touch();
      if (next !== side) {
        setSide(next);
        // 100 dollars must never turn into 100 tokens.
        setText("");
      }
    },
    text,
    setText: (next) => {
      touch();
      setText(next);
    },
    slippageBps,
    setSlippageBps: (bps) => {
      touch();
      setSlippageBps(bps);
    },
    spendableRaw,
    solLamports: held?.sol ?? null,
    balance:
      status === "signed-out" || status === "unavailable"
        ? "signed-out"
        : held !== null
          ? balances.isError
            ? "old"
            : "ready"
          : // The count stays while it tries again by itself, so the message doesn't blink.
            balances.errorUpdateCount > 0 && !askedBalance
            ? "failed"
            : "loading",
    retryBalance: () => {
      markInUse();
      askBalance(checkBalance());
    },
    problem,
    quote,
    refreshQuote: () => {
      touch();
      refresh();
    },
    acceptImpact: () => {
      touch();
      acceptImpact();
    },
    touch,
  };
}

const fractionOf = (text: string) => text.trim().split(/[.,]/)[1]?.length ?? 0;

function heldIn({ balances }: Balances, mint: string) {
  const of = (wanted: string) =>
    BigInt(balances.find(({ token }) => token.mint === wanted)?.amountRaw ?? "0");
  return { usdc: of(USDC.mint), sol: of(SOL.mint), token: of(mint) };
}
