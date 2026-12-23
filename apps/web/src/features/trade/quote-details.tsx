import { formatBps, formatPrice } from "@repo/format";
import { priceOf, type Quote } from "./amount";
import { Row } from "./row";
import { SlippageField } from "./slippage-field";
import { costInSol, costInUsd } from "./trade-words";
import { useSolPrice } from "./use-sol-price";

/** Everything a trade costs, and how it's made. Without a price, only what can be set. */
export function QuoteDetails({
  quote,
  tokenDecimals,
  slippageBps,
  onSlippageChange,
}: {
  quote: Quote | null;
  tokenDecimals: number;
  slippageBps: number;
  onSlippageChange: (bps: number) => void;
}) {
  const solPrice = useSolPrice();
  const price = quote === null ? null : priceOf(quote, tokenDecimals);

  return (
    <>
      <dl data-details="" className="text-body">
        {quote !== null && (
          <>
            {price !== null && <Row label="Price">{formatPrice(price)}</Row>}
            <Row label="Price impact">{formatBps(quote.priceImpactBps)}</Row>
            {BigInt(quote.feeUsdcMicro) > 0n && (
              <Row label={`Platform fee (${formatBps(quote.feeBps)})`}>
                {costInUsd(BigInt(quote.feeUsdcMicro))}
              </Row>
            )}
            {quote.providerFeeBps > 0 && (
              <Row label="Swap provider's fee">{formatBps(quote.providerFeeBps)}</Row>
            )}
            <Row label="Network fee">{costInSol(BigInt(quote.networkFeeLamports), solPrice)}</Row>
            {BigInt(quote.accountRentLamports) > 0n && (
              <Row label="New token accounts (one time)">
                {costInSol(BigInt(quote.accountRentLamports), solPrice)}
              </Row>
            )}
          </>
        )}
        <Row label="Slippage">
          <SlippageField bps={slippageBps} onChange={onSlippageChange} />
        </Row>
        {quote !== null && <Row label="Route">{quote.routeLabel}</Row>}
      </dl>
      <p className="mt-3 text-fine text-ink-2">Not financial advice.</p>
    </>
  );
}
