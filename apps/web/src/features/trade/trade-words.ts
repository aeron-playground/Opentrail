// A trade's numbers as the screen shows them. What the person gives or pays is rounded up, and
// what they get is rounded down, so the screen never promises more than there is.
import { formatPrice, formatTokenAmount, formatTokenAmountExact, formatUsd } from "@repo/format";
import { marketValue } from "@repo/pnl";
import { SOL } from "@repo/solana";
import { CENT_MICRO, priceOf, type Quote, receives, wholeCents } from "./amount";
import type { TradeToken } from "./use-trade";

/** Micro-USDC as a cost: "$0.02". Under a cent isn't "$0.00", which would read as free. */
export const costInUsd = (micro: bigint) =>
  micro < CENT_MICRO ? `Less than ${formatUsd(CENT_MICRO)}` : formatUsd(centsUp(micro));

/** A cost in SOL, told in dollars; in SOL while its price isn't known. */
export const costInSol = (lamports: bigint, solPrice: string | null) =>
  solPrice === null
    ? formatTokenAmount(lamports, SOL.decimals, { symbol: SOL.symbol })
    : costInUsd(marketValue(lamports, SOL.decimals, solPrice));

export type TradeWords = {
  gives: string;
  getsAbout: string;
  getsLeast: string;
  /** Null when the amounts are too small to tell. */
  price: string | null;
};

export function tradeWords(quote: Quote, token: TradeToken): TradeWords {
  const { expected, least } = receives(quote);
  const price = priceOf(quote, token.decimals);
  const given = BigInt(quote.inAmountRaw);
  const buying = quote.side === "buy";
  const gets = (raw: bigint) =>
    buying
      ? formatTokenAmount(raw, token.decimals, { symbol: token.symbol, rounding: "down" })
      : formatUsd(wholeCents(raw), { full: true });
  return {
    gives: buying
      ? formatUsd(centsUp(given), { full: true })
      : formatTokenAmountExact(given, token.decimals, { symbol: token.symbol }),
    getsAbout: gets(expected),
    getsLeast: gets(least),
    price: price === null ? null : formatPrice(price),
  };
}

/** What a confirmed trade did. "About", because the exact amount isn't known here. */
export function doneWords(quote: Quote, token: TradeToken): string {
  const { gives, getsAbout } = tradeWords(quote, token);
  return quote.side === "buy" ? `Bought about ${getsAbout}` : `Sold ${gives}`;
}

const centsUp = (micro: bigint) => wholeCents(micro + CENT_MICRO - 1n);
