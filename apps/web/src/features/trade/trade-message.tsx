// What stands between the person and a price, in words, and what they can do about it. Shared by
// the form and the review, so both say the same.
import { WarningIcon } from "@phosphor-icons/react/Warning";
import { WarningCircleIcon } from "@phosphor-icons/react/WarningCircle";
import { formatBps, formatTokenAmount } from "@repo/format";
import { ERRORS, HIGH_IMPACT_BPS, IMPACT_WARN_BPS, SLIPPAGE_BPS } from "@repo/shared";
import { SOL, USDC } from "@repo/solana";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useRef } from "react";
import { Button, buttonVariants } from "../../components/ui/button";
import { ApiError, isApiError } from "../../lib/api";
import { cn } from "../../lib/cn";
import { impactCost, localDecimalSign, type Quote, solCaution } from "./amount";
import { costInUsd } from "./trade-words";
import type { Trade, TradeToken } from "./use-trade";

// Asking again gives the same answer to these.
const FINAL_CODES = ["TOKEN_NOT_SUPPORTED", "AMOUNT_TOO_SMALL", "AMOUNT_TOO_LARGE"];

export function TradeMessage({
  id,
  token,
  trade,
  children,
}: {
  id?: string;
  token: TradeToken;
  trade: Trade;
  /** Shown above the message. */
  children?: ReactNode;
}) {
  const message = messageFor(token, trade);
  const answer = useRef<HTMLElement>(null);
  return (
    <section
      ref={answer}
      aria-label="What you get"
      tabIndex={-1}
      className="flex min-h-11 flex-col justify-center outline-none"
    >
      {children}
      <div className="flex items-center justify-between gap-3">
        <div id={id} role="status">
          {message !== null && <MessageText {...message} />}
        </div>
        {message?.action !== undefined && (
          // Pressing it makes it go away, so the keyboard's place moves here first.
          <ActionButton action={message.action} onPress={() => answer.current?.focus()} />
        )}
      </div>
    </section>
  );
}

/** What the person should know before they go on. It doesn't stop them. */
export function TradeCautions({ trade }: { trade: Trade }) {
  const { quote, solLamports } = trade;
  // An older balance could warn about SOL that has since arrived.
  const sol =
    quote.state === "ready" && solLamports !== null && trade.balance === "ready"
      ? solCaution({ quote: quote.quote, solLamports })
      : null;
  return (
    <>
      {sol === "stops_next" && (
        <Caution>After this trade, you need to add SOL before you can trade again.</Caution>
      )}
      {sol === "low" && solLamports !== null && (
        <Caution>
          {`You have ${formatTokenAmount(solLamports, SOL.decimals, { symbol: SOL.symbol, rounding: "down" })} left for network fees. Add some soon.`}
        </Caution>
      )}
      {quote.state === "ready" && quote.quote.priceImpactBps >= IMPACT_WARN_BPS && (
        <Caution>{impactWords(quote.quote)}</Caution>
      )}
      {trade.slippageBps > SLIPPAGE_BPS.warnAbove && (
        <Caution>
          {`Slippage is above ${formatBps(SLIPPAGE_BPS.warnAbove)}, so you could get a clearly worse price.`}
        </Caution>
      )}
    </>
  );
}

// A small impact is told as a number; from the point where it needs a yes, also as money.
function impactWords(quote: Quote): string {
  const words = `This trade moves the price by ${formatBps(quote.priceImpactBps)}.`;
  const cost = quote.priceImpactBps >= HIGH_IMPACT_BPS ? impactCost(quote) : null;
  return cost === null ? words : `${words} That costs you about ${costInUsd(cost)}.`;
}

type Action = { label: string; onClick: () => void } | { label: string; to: "/deposit" };
type Message = { text: string; look: "problem" | "quiet" | "spoken"; action?: Action };

const ADD_FUNDS: Action = { label: "Add funds", to: "/deposit" };
const ADD_SOL: Action = { label: "Add SOL", to: "/deposit" };

// One thing at a time: the first that stands between the person and a price.
function messageFor(token: TradeToken, trade: Trade): Message | null {
  const { side, problem, balance, quote } = trade;
  switch (problem) {
    case "not_a_number":
      return { look: "problem", text: `Enter a number, such as 1000 or 0${localDecimalSign()}5.` };
    case "too_many_decimals": {
      const decimals = side === "buy" ? USDC.decimals : token.decimals;
      return { look: "problem", text: `Use at most ${decimals} decimals.` };
    }
    case "too_small":
      return { look: "problem", text: ERRORS.AMOUNT_TOO_SMALL.message };
    case "not_enough":
      return side === "buy"
        ? { look: "problem", text: "You don't have enough USDC.", action: ADD_FUNDS }
        : { look: "problem", text: `You don't have enough ${token.symbol}.` };
    case "needs_sol":
      return { look: "problem", text: ERRORS.INSUFFICIENT_SOL_FOR_FEES.message, action: ADD_SOL };
    case null:
      break;
  }
  if (balance === "failed") {
    return {
      look: "problem",
      text: "We couldn't check your balance. Try again.",
      action: { label: "Try again", onClick: trade.retryBalance },
    };
  }
  switch (quote.state) {
    case "none":
      return null;
    case "loading":
      return { look: "quiet", text: "Getting a price…" };
    case "ready":
      return { look: "spoken", text: "Price ready." };
    case "paused":
      return {
        look: "quiet",
        text: "The price is paused.",
        action: { label: "Refresh price", onClick: trade.refreshQuote },
      };
    case "failed":
      return {
        look: "problem",
        text: quoteProblem(quote.error),
        action: quoteAction(quote.error, trade),
      };
  }
}

function quoteAction(error: Error, trade: Trade): Action | undefined {
  if (isApiError(error, "INSUFFICIENT_SOL_FOR_FEES")) {
    return ADD_SOL;
  }
  if (isApiError(error, "INSUFFICIENT_BALANCE")) {
    return trade.side === "buy" ? ADD_FUNDS : undefined;
  }
  if (isApiError(error, "PRICE_IMPACT_TOO_HIGH")) {
    return { label: "Show the price", onClick: trade.acceptImpact };
  }
  return FINAL_CODES.some((code) => isApiError(error, code))
    ? undefined
    : { label: "Try again", onClick: trade.refreshQuote };
}

function quoteProblem(error: Error): string {
  if (isApiError(error, "PRICE_IMPACT_TOO_HIGH")) {
    return `${error.message} Try a smaller amount.`;
  }
  if (isApiError(error, "FEATURE_DISABLED")) {
    return "Trading is paused right now.";
  }
  return error instanceof ApiError
    ? error.message
    : "We couldn't get a price. Check your connection and try again.";
}

// Problems carry an icon, never color alone.
function MessageText({ text, look }: Message) {
  if (look === "spoken") {
    return <span className="sr-only">{text}</span>;
  }
  return look === "quiet" ? (
    <p className="text-ink-2">{text}</p>
  ) : (
    <p className="flex items-start gap-2">
      <WarningCircleIcon size={20} aria-hidden="true" className="mt-px shrink-0" />
      {text}
    </p>
  );
}

function ActionButton({ action, onPress }: { action: Action; onPress: () => void }) {
  return "to" in action ? (
    <Link to={action.to} className={cn(buttonVariants({ variant: "secondary" }), "shrink-0")}>
      {action.label}
    </Link>
  ) : (
    <Button
      variant="secondary"
      className="shrink-0"
      onClick={() => {
        onPress();
        action.onClick();
      }}
    >
      {action.label}
    </Button>
  );
}

function Caution({ children }: { children: string }) {
  return (
    <p className="flex items-start gap-2 rounded-control bg-caution-bg px-3 py-3 text-caution">
      <WarningIcon size={20} aria-hidden="true" className="mt-px shrink-0" />
      {children}
    </p>
  );
}
