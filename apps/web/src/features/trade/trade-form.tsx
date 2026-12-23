import { CaretDownIcon } from "@phosphor-icons/react/CaretDown";
import { WarningIcon } from "@phosphor-icons/react/Warning";
import { WarningCircleIcon } from "@phosphor-icons/react/WarningCircle";
import { formatBps, formatTokenAmount, formatUsd } from "@repo/format";
import {
  ERRORS,
  IMPACT_WARN_BPS,
  MICRO_USDC_PER_USD,
  SLIPPAGE_BPS,
  SOL_FEE_RESERVE_LAMPORTS,
} from "@repo/shared";
import { SOL, USDC } from "@repo/solana";
import { Link } from "@tanstack/react-router";
import { useId, useRef, useState } from "react";
import { Button, buttonVariants } from "../../components/ui/button";
import { Skeleton } from "../../components/ui/skeleton";
import { ApiError, isApiError } from "../../lib/api";
import { cn } from "../../lib/cn";
import { useAuth } from "../auth/auth-context";
import { SIGN_IN_UNAVAILABLE, useSignIn } from "../auth/sign-in";
import {
  amountText,
  localDecimalSign,
  type Quote,
  receives,
  type Side,
  shareOf,
  wholeCents,
} from "./amount";
import { QuoteDetails } from "./quote-details";
import type { Trade, TradeToken } from "./use-trade";

const SIDES: { side: Side; label: string }[] = [
  { side: "buy", label: "Buy" },
  { side: "sell", label: "Sell" },
];
const DOLLAR_CHIPS = [10n, 50n, 100n];
const SHARE_CHIPS = [25, 50, 100] as const;
// Asking again gives the same answer to these.
const FINAL_CODES = [
  "TOKEN_NOT_SUPPORTED",
  "AMOUNT_TOO_SMALL",
  "AMOUNT_TOO_LARGE",
  "PRICE_IMPACT_TOO_HIGH",
];

/** The order ticket: side, amount, and what the person gets for it. */
export function TradeForm({ token, trade }: { token: TradeToken; trade: Trade }) {
  const { status } = useAuth();
  const { openSignIn } = useSignIn();
  const [detailsOpen, setDetailsOpen] = useState(false);
  const amountId = useId();
  const messageId = useId();
  const detailsId = useId();
  const { side, text, spendableRaw, problem, quote } = trade;
  const buying = side === "buy";
  const sign = localDecimalSign();
  const ready = quote.state === "ready" ? quote.quote : null;
  const message = messageFor(token, trade);
  const answer = useRef<HTMLElement>(null);
  const max = spendableRaw === null ? 0n : wholeCents(spendableRaw);

  const fill = (raw: bigint) =>
    trade.setText(amountText(raw, buying ? USDC.decimals : token.decimals, sign));

  return (
    <div className="flex flex-col gap-4">
      <fieldset className="grid grid-cols-2 gap-1">
        <legend className="sr-only">Buy or sell</legend>
        {SIDES.map((option) => (
          <button
            key={option.side}
            type="button"
            aria-pressed={option.side === side}
            onClick={() => trade.setSide(option.side)}
            className={cn(
              "min-h-11 rounded-control font-medium text-body",
              option.side === side ? "bg-paper-2 text-ink" : "text-ink-2 hover:text-ink",
            )}
          >
            {option.label}
          </button>
        ))}
      </fieldset>

      <div>
        <label htmlFor={amountId} className="text-ink-2 text-meta">
          {buying ? "Amount in dollars" : `Amount in ${token.symbol}`}
        </label>
        <div className="flex items-baseline gap-2 border-line border-b font-condensed font-semibold focus-within:border-ink">
          {buying && (
            <span aria-hidden="true" className="text-hero text-ink-2">
              $
            </span>
          )}
          <input
            id={amountId}
            name="amount"
            inputMode="decimal"
            autoComplete="off"
            placeholder="0"
            aria-invalid={problem !== null && problem !== "needs_sol"}
            aria-describedby={messageId}
            value={text}
            onChange={(event) => trade.setText(event.target.value)}
            className={cn(
              "h-14 w-full min-w-0 flex-1 bg-transparent tabular-nums outline-none placeholder:text-ink-3",
              // A long amount gets smaller letters, so all of it stays in view.
              text.length > 9 ? "text-title" : "text-hero",
            )}
          />
          {!buying && (
            <span aria-hidden="true" className="text-ink-2 text-section">
              {token.symbol}
            </span>
          )}
        </div>
      </div>

      <div className="flex flex-col gap-2">
        <fieldset className="flex gap-2">
          <legend className="sr-only">Quick amounts</legend>
          {buying ? (
            <>
              {DOLLAR_CHIPS.map((dollars) => (
                <Chip key={String(dollars)} onClick={() => fill(dollars * MICRO_USDC_PER_USD)}>
                  {`$${dollars}`}
                </Chip>
              ))}
              <Chip disabled={max === 0n} onClick={() => fill(max)}>
                Max
              </Chip>
            </>
          ) : (
            SHARE_CHIPS.map((percent) => {
              const share = shareOf(spendableRaw ?? 0n, percent);
              return (
                <Chip key={percent} disabled={share === 0n} onClick={() => fill(share)}>
                  {`${percent}%`}
                </Chip>
              );
            })
          )}
        </fieldset>
        <Available token={token} trade={trade} />
      </div>

      <section
        ref={answer}
        aria-label="What you get"
        tabIndex={-1}
        className="flex min-h-11 flex-col justify-center outline-none"
      >
        {ready !== null && <Receives quote={ready} token={token} />}
        <div className="flex items-center justify-between gap-3">
          <div id={messageId} role="status">
            {message !== null && <MessageText {...message} />}
          </div>
          {message?.action !== undefined && (
            // Pressing it makes it go away, so the keyboard's place moves here first.
            <ActionButton action={message.action} onPress={() => answer.current?.focus()} />
          )}
        </div>
      </section>

      {ready !== null && ready.priceImpactBps >= IMPACT_WARN_BPS && (
        <Caution>{`This trade moves the price by ${formatBps(ready.priceImpactBps)}.`}</Caution>
      )}
      {trade.slippageBps > SLIPPAGE_BPS.warnAbove && (
        <Caution>
          {`Slippage is above ${formatBps(SLIPPAGE_BPS.warnAbove)}, so you could get a clearly worse price.`}
        </Caution>
      )}

      {status === "signed-out" && (
        <Button variant={side} onClick={openSignIn}>
          {buying ? "Sign in to buy" : "Sign in to sell"}
        </Button>
      )}
      {status === "unavailable" && <p className="text-ink-2">{SIGN_IN_UNAVAILABLE}</p>}

      <div>
        <Button
          variant="ghost"
          aria-expanded={detailsOpen}
          aria-controls={detailsId}
          onClick={() => {
            trade.touch();
            setDetailsOpen(!detailsOpen);
          }}
          className="-mx-2 px-2"
        >
          Details
          <CaretDownIcon
            size={16}
            aria-hidden="true"
            className={detailsOpen ? "rotate-180" : undefined}
          />
        </Button>
        <div id={detailsId}>
          {detailsOpen && (
            <QuoteDetails
              quote={ready}
              tokenDecimals={token.decimals}
              slippageBps={trade.slippageBps}
              onSlippageChange={trade.setSlippageBps}
            />
          )}
        </div>
      </div>
    </div>
  );
}

function Chip({
  children,
  ...props
}: {
  children: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <Button variant="secondary" className="min-w-0 flex-1 px-2 tabular-nums" {...props}>
      {children}
    </Button>
  );
}

function Available({ token, trade }: { token: TradeToken; trade: Trade }) {
  const { side, spendableRaw, balance } = trade;
  if (balance === "loading") {
    return (
      <div role="status">
        <span className="sr-only">Loading your balance</span>
        <Skeleton className="h-4.5 w-32" />
      </div>
    );
  }
  if (spendableRaw === null) {
    return null;
  }
  return (
    <div className="text-ink-2 text-meta tabular-nums">
      <p>
        {`Available ${
          side === "buy"
            ? formatUsd(wholeCents(spendableRaw), { full: true })
            : formatTokenAmount(spendableRaw, token.decimals, {
                symbol: token.symbol,
                rounding: "down",
              })
        }`}
      </p>
      {side === "sell" && token.mint === SOL.mint && spendableRaw > 0n && (
        <p>
          {`${formatTokenAmount(SOL_FEE_RESERVE_LAMPORTS, SOL.decimals, { symbol: SOL.symbol })} stays in your wallet for network fees.`}
        </p>
      )}
      <div role="status">
        {balance === "old" && (
          <p>We couldn't check your balance just now, so this may be out of date.</p>
        )}
      </div>
    </div>
  );
}

// Outside the live region: numbers that change every 15 seconds would never stop being read out.
function Receives({ quote, token }: { quote: Quote; token: TradeToken }) {
  const { expected, least } = receives(quote);
  const [about, atLeast] =
    quote.side === "buy"
      ? [
          formatTokenAmount(expected, token.decimals, { symbol: token.symbol, rounding: "down" }),
          formatTokenAmount(least, token.decimals, { rounding: "down" }),
        ]
      : [formatUsd(wholeCents(expected)), formatUsd(wholeCents(least))];
  return (
    <p className="tabular-nums">
      <span className="font-medium text-row">{`You get about ${about}`}</span>{" "}
      <span className="text-ink-2">{`(at least ${atLeast})`}</span>
    </p>
  );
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
  return FINAL_CODES.some((code) => isApiError(error, code))
    ? undefined
    : { label: "Try again", onClick: trade.refreshQuote };
}

function quoteProblem(error: Error): string {
  if (isApiError(error, "PRICE_IMPACT_TOO_HIGH")) {
    return `${error.message} Try a smaller amount.`;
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
