import { CaretDownIcon } from "@phosphor-icons/react/CaretDown";
import { formatTokenAmount, formatUsd } from "@repo/format";
import { MICRO_USDC_PER_USD, SOL_LOW_LAMPORTS } from "@repo/shared";
import { SOL, USDC } from "@repo/solana";
import { type RefCallback, useId, useState } from "react";
import { Button } from "../../components/ui/button";
import { Skeleton } from "../../components/ui/skeleton";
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
import { TradeCautions, TradeMessage } from "./trade-message";
import { useSolPrice } from "./use-sol-price";
import type { Trade, TradeToken } from "./use-trade";

const SIDES: { side: Side; label: string }[] = [
  { side: "buy", label: "Buy" },
  { side: "sell", label: "Sell" },
];
const DOLLAR_CHIPS = [10n, 50n, 100n];
const SHARE_CHIPS = [25, 50, 100] as const;

/** The order ticket: side, amount, and what the person gets for it. */
export function TradeForm({
  token,
  trade,
  sellOnly,
  formRef,
  waitsFor,
  onReview,
}: {
  token: TradeToken;
  trade: Trade;
  /** The token can't be bought any more. */
  sellOnly: boolean;
  formRef: RefCallback<HTMLElement>;
  /** The token of another trade that isn't done yet. Only one can run at a time. */
  waitsFor: string | null;
  onReview: () => void;
}) {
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
  const max = spendableRaw === null ? 0n : wholeCents(spendableRaw);

  const fill = (raw: bigint) =>
    trade.setText(amountText(raw, buying ? USDC.decimals : token.decimals, sign));

  return (
    <section
      ref={formRef}
      aria-label="Your trade"
      tabIndex={-1}
      className="flex flex-col gap-4 outline-none"
    >
      {sellOnly ? (
        <p>You can't buy this token here any more. You can still sell what you have.</p>
      ) : (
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
      )}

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

      <TradeMessage id={messageId} token={token} trade={trade}>
        {ready !== null && <Receives quote={ready} token={token} />}
      </TradeMessage>
      <TradeCautions trade={trade} />

      {status === "signed-in" &&
        (waitsFor === null ? (
          <Button variant={side} disabled={ready === null} onClick={onReview}>
            {`Review ${side}`}
          </Button>
        ) : (
          <p>{`Your ${waitsFor} trade isn't done yet. You can make the next one after it.`}</p>
        ))}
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
    </section>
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
          {`${formatTokenAmount(SOL_LOW_LAMPORTS, SOL.decimals, { symbol: SOL.symbol })} stays in your wallet for network fees.`}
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
  // Loaded already here, so the review can tell its costs in dollars from the start.
  useSolPrice();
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
