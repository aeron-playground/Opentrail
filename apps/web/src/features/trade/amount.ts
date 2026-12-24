// The arithmetic of a trade, in whole units only (ADR 0009). Nothing here rounds in the person's
// favour: what they can spend and what they get are rounded down.
import type { components } from "@repo/api-client";
import { ratioToDecimal, unitsToDecimal } from "@repo/format";
import { pow10 } from "@repo/pnl";
import { MIN_TRADE_MICRO_USDC, SOL_FEE_RESERVE_LAMPORTS, SOL_LOW_LAMPORTS } from "@repo/shared";
import { SOL, USDC } from "@repo/solana";

export type Side = "buy" | "sell";
export type Quote = components["schemas"]["SwapQuote"];
export type DecimalSign = "." | ",";

export const CENT_MICRO = 10_000n;

/** The sign between whole and fraction where this person lives: "0.5" or "0,5". */
export function localDecimalSign(locale?: string): DecimalSign {
  const parts = new Intl.NumberFormat(locale).formatToParts(1.5);
  return parts.some(({ type, value }) => type === "decimal" && value === ",") ? "," : ".";
}

/** A typed amount in raw units; null when it isn't a number, or could mean two numbers. */
export function parseAmount(
  text: string,
  decimals: number,
  decimalSign: DecimalSign,
): bigint | null {
  const match = /^(\d*)(?:([.,])(\d*))?$/.exec(text.trim());
  const [, whole = "", sign = decimalSign, fraction = ""] = match ?? [];
  if (match === null || whole + fraction === "" || fraction.length > decimals) {
    return null;
  }
  // "1,000" is a thousand to one person and one to another, so it's asked again, not guessed.
  if (sign !== decimalSign && fraction.length === 3 && /^[1-9]\d{0,2}$/.test(whole)) {
    return null;
  }
  return BigInt(whole + fraction.padEnd(decimals, "0"));
}

/** Raw units as text for the amount field, with every digit. */
export function amountText(raw: bigint, decimals: number, decimalSign: DecimalSign): string {
  return unitsToDecimal(raw, decimals).replace(".", decimalSign);
}

/** The most this trade can use. Selling SOL keeps enough back to trade again. */
export function spendable(
  side: Side,
  mint: string,
  balances: { usdc: bigint; sol: bigint; token: bigint },
): bigint {
  if (side === "buy") {
    return balances.usdc;
  }
  if (mint !== SOL.mint) {
    return balances.token;
  }
  return balances.sol > SOL_LOW_LAMPORTS ? balances.sol - SOL_LOW_LAMPORTS : 0n;
}

export function shareOf(raw: bigint, percent: 25 | 50 | 100): bigint {
  return (raw * BigInt(percent)) / 100n;
}

/** Micro-USDC without the part of a cent that the screen doesn't show. */
export function wholeCents(micro: bigint): bigint {
  return micro - (micro % CENT_MICRO);
}

export type AmountProblem = "too_small" | "not_enough";

/** What stops a trade before asking for a price. The API checks all of it again. */
export function problemWith({
  side,
  amountRaw,
  spendableRaw,
}: {
  side: Side;
  amountRaw: bigint;
  spendableRaw: bigint;
}): AmountProblem | null {
  // What a sell is worth depends on the price, so only the API can tell if it's too small.
  if (side === "buy" && amountRaw < MIN_TRADE_MICRO_USDC) {
    return "too_small";
  }
  return amountRaw > spendableRaw ? "not_enough" : null;
}

/** What a trade means for the SOL that pays network fees. */
export function solCaution({
  quote,
  solLamports,
}: {
  quote: Pick<
    Quote,
    "side" | "mint" | "inAmountRaw" | "networkFeeLamports" | "accountRentLamports"
  >;
  solLamports: bigint;
}): "stops_next" | "low" | null {
  const isSol = quote.mint === SOL.mint;
  if (isSol && quote.side === "buy") {
    return null;
  }
  const sold = isSol ? BigInt(quote.inAmountRaw) : 0n;
  const left =
    solLamports - sold - BigInt(quote.networkFeeLamports) - BigInt(quote.accountRentLamports);
  if (left < SOL_FEE_RESERVE_LAMPORTS) {
    return "stops_next";
  }
  return solLamports < SOL_LOW_LAMPORTS ? "low" : null;
}

type QuoteAmounts = Pick<
  Quote,
  "side" | "inAmountRaw" | "expectedOutRaw" | "minOutRaw" | "feeUsdcMicro"
>;

/** What the person gets. On a sell, the platform fee comes out of it after the swap. */
export function receives(quote: QuoteAmounts): { expected: bigint; least: bigint } {
  const fee = quote.side === "sell" ? BigInt(quote.feeUsdcMicro) : 0n;
  return { expected: BigInt(quote.expectedOutRaw) - fee, least: BigInt(quote.minOutRaw) - fee };
}

/** Dollars for one token, as a decimal string, with the platform fee left out. */
export function priceOf(quote: QuoteAmounts, tokenDecimals: number): string | null {
  const [usdc, token] =
    quote.side === "buy"
      ? [BigInt(quote.inAmountRaw) - BigInt(quote.feeUsdcMicro), BigInt(quote.expectedOutRaw)]
      : [BigInt(quote.expectedOutRaw), BigInt(quote.inAmountRaw)];
  if (token === 0n) {
    return null;
  }
  return ratioToDecimal(usdc * pow10(tokenDecimals), token * pow10(USDC.decimals), 12);
}

/** What the price impact costs, in micro-USDC, rounded up; null when it takes everything. */
export function impactCost(
  quote: Pick<Quote, "side" | "inAmountRaw" | "expectedOutRaw" | "priceImpactBps">,
): bigint | null {
  const impact = BigInt(quote.priceImpactBps);
  if (impact >= ALL_BPS) {
    return null;
  }
  return quote.side === "buy"
    ? ceilDiv(BigInt(quote.inAmountRaw) * impact, ALL_BPS)
    : // What comes out has already lost the impact.
      ceilDiv(BigInt(quote.expectedOutRaw) * impact, ALL_BPS - impact);
}

const ALL_BPS = 10_000n;
const ceilDiv = (value: bigint, by: bigint) => (value + by - 1n) / by;

/** The impact as the person accepts it: a whole percent, rounded up. */
export function impactPercent(bps: number): number {
  return Math.ceil(bps / 100);
}
