import { formatBps, formatPrice, formatTokenAmount, formatUsd } from "@repo/format";
import { marketValue } from "@repo/pnl";
import { SOL } from "@repo/solana";
import type { ReactNode } from "react";
import { useToken } from "../tokens/use-token";
import { priceOf, type Quote } from "./amount";
import { SlippageField } from "./slippage-field";

const CENT_MICRO = 10_000n;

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
  const solPrice = useToken(SOL.mint).data?.priceUsd ?? null;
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
                {smallUsd(BigInt(quote.feeUsdcMicro))}
              </Row>
            )}
            {quote.providerFeeBps > 0 && (
              <Row label="Swap provider's fee">{formatBps(quote.providerFeeBps)}</Row>
            )}
            <Row label="Network fee">{solCost(BigInt(quote.networkFeeLamports), solPrice)}</Row>
            {BigInt(quote.accountRentLamports) > 0n && (
              <Row label="New token accounts (one time)">
                {solCost(BigInt(quote.accountRentLamports), solPrice)}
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

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap justify-between gap-x-4 gap-y-1 border-line border-b py-3">
      <dt className="text-ink-2">{label}</dt>
      <dd className="min-w-0 text-right tabular-nums">{children}</dd>
    </div>
  );
}

// "$0.00" would read as free.
const smallUsd = (micro: bigint) =>
  micro < CENT_MICRO ? `Less than ${formatUsd(CENT_MICRO)}` : formatUsd(micro);

const solCost = (lamports: bigint, solPrice: string | null) =>
  solPrice === null
    ? formatTokenAmount(lamports, SOL.decimals, { symbol: SOL.symbol })
    : smallUsd(marketValue(lamports, SOL.decimals, solPrice));
