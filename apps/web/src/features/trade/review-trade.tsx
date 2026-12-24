import { formatBps } from "@repo/format";
import { HIGH_IMPACT_BPS } from "@repo/shared";
import { type RefCallback, useEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import { impactPercent, type Quote } from "./amount";
import { Row } from "./row";
import { TradeCautions, TradeMessage } from "./trade-message";
import { costInSol, costInUsd, tradeWords } from "./trade-words";
import { useSolPrice } from "./use-sol-price";
import type { Trade, TradeToken } from "./use-trade";

/** Presses this soon after a change are ignored: they were meant for what was there before. */
const SETTLE_MS = 500;

/** The last look before a trade: what goes out, what comes in, and every cost. */
export function ReviewTrade({
  token,
  trade,
  headingRef,
  onBack,
  onConfirm,
}: {
  token: TradeToken;
  trade: Trade;
  headingRef: RefCallback<HTMLElement>;
  onBack: () => void;
  /** With the price on the screen at the press. */
  onConfirm: (quote: Quote) => void;
}) {
  const { side } = trade;
  const quote = trade.quote.state === "ready" ? trade.quote.quote : null;
  // The highest impact the person said yes to, in percent. A worse one needs a new yes.
  const [accepted, setAccepted] = useState<number | null>(null);
  const impact =
    quote !== null && quote.priceImpactBps >= HIGH_IMPACT_BPS
      ? impactPercent(quote.priceImpactBps)
      : null;
  const agreed = impact === null || (accepted !== null && impact <= accepted);
  const isMeant = usePressGuard(impact);
  return (
    <div className="flex flex-col gap-4">
      <h2 ref={headingRef} tabIndex={-1} className="font-semibold text-section outline-none">
        {`Review your ${side}`}
      </h2>
      {quote !== null && <Costs quote={quote} token={token} />}
      <TradeMessage token={token} trade={trade}>
        {quote !== null && (
          <p className="text-ink-2">
            {`If you would get less than ${tradeWords(quote, token).getsLeast}, the trade fails and only the network fee is used.`}
          </p>
        )}
      </TradeMessage>
      <TradeCautions trade={trade} />
      {impact !== null && (
        <div>
          <label className="flex min-h-11 items-center gap-3">
            <input
              type="checkbox"
              checked={agreed}
              onChange={(event) => {
                trade.touch();
                if (!event.target.checked) {
                  setAccepted(null);
                } else if (isMeant()) {
                  setAccepted(impact);
                }
              }}
              className="size-5 shrink-0 accent-ink"
            />
            {`I accept a price impact of up to ${agreed ? accepted : impact}%.`}
          </label>
          {/* Below the box, so the box stays where it is when this comes and goes. */}
          <div role="status">
            {!agreed && accepted !== null && (
              <p className="text-ink-2">The price impact went up. Tick the box again to go on.</p>
            )}
          </div>
        </div>
      )}
      {/* Side by side: when a line above pushes them down, Confirm never lands where Back was. */}
      <div className="flex gap-3">
        <Button variant="secondary" onClick={onBack}>
          Back
        </Button>
        {quote !== null && <ConfirmButton quote={quote} disabled={!agreed} onConfirm={onConfirm} />}
      </div>
    </div>
  );
}

function Costs({ quote, token }: { quote: Quote; token: TradeToken }) {
  const solPrice = useSolPrice();
  const words = tradeWords(quote, token);
  const accounts = BigInt(quote.accountRentLamports);
  return (
    <dl className="text-body">
      <Row label={quote.side === "buy" ? "You pay" : "You sell"}>{words.gives}</Row>
      <Row label="You get about">{words.getsAbout}</Row>
      <Row label="At least">{words.getsLeast}</Row>
      {words.price !== null && <Row label="Price">{words.price}</Row>}
      {quote.feeBps > 0 && (
        <Row label={`Platform fee (${formatBps(quote.feeBps)})`}>
          {costInUsd(BigInt(quote.feeUsdcMicro))}
        </Row>
      )}
      {quote.providerFeeBps > 0 && (
        <Row label="Swap provider's fee">{formatBps(quote.providerFeeBps)}</Row>
      )}
      <Row label="Network fee, at most">
        {costInSol(BigInt(quote.networkFeeLamports), solPrice)}
      </Row>
      {/* Always here: the next price can need one, and the buttons should stay where they are. */}
      <Row label="New token accounts (one time)">
        {accounts > 0n ? costInSol(accounts, solPrice) : "None"}
      </Row>
    </dl>
  );
}

/** Whether a press now is meant for `what`: it has been on the screen long enough to be read. */
function usePressGuard(what: string | number | null): () => boolean {
  const shown = useRef({ what, at: Number.POSITIVE_INFINITY });
  useEffect(() => {
    shown.current = { what, at: performance.now() };
  }, [what]);
  return () => shown.current.what === what && performance.now() - shown.current.at >= SETTLE_MS;
}

function ConfirmButton({
  quote,
  disabled,
  onConfirm,
}: {
  quote: Quote;
  disabled: boolean;
  onConfirm: (quote: Quote) => void;
}) {
  const isMeant = usePressGuard(quote.id);
  return (
    <Button
      variant={quote.side}
      disabled={disabled}
      className="flex-1"
      onClick={() => {
        if (isMeant()) {
          onConfirm(quote);
        }
      }}
    >
      {`Confirm ${quote.side}`}
    </Button>
  );
}
