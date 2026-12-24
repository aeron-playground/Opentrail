import type { Transaction } from "@repo/db";
import { CANDLE_TIMEFRAMES, type CandleTimeframe, candles, tokenPrices } from "@repo/db";
import { USDC } from "@repo/solana";
import { and, eq, gt, lte, or } from "drizzle-orm";

const MINUTE = 60_000;
// Prices are refreshed every few seconds, so an older one means the source has stopped.
const FRESH_MS = 5 * MINUTE;
const CANDLE_MS: Record<CandleTimeframe, number> = {
  "15m": 15 * MINUTE,
  "1h": 60 * MINUTE,
  "4h": 240 * MINUTE,
  "1d": 1_440 * MINUTE,
};

/**
 * What one whole token cost in dollars at a moment, as a decimal string, or null when we don't
 * know. Now is the current price; earlier is the close of the shortest candle around it.
 */
export async function priceAt(
  tx: Transaction,
  mint: string,
  at: Date,
  now = new Date(),
): Promise<string | null> {
  if (mint === USDC.mint) {
    return "1";
  }
  const before = (ms: number, time: Date) => new Date(time.getTime() - ms);
  if (at >= before(FRESH_MS, now)) {
    const [current] = await tx
      .select({ priceUsd: tokenPrices.priceUsd })
      .from(tokenPrices)
      .where(and(eq(tokenPrices.mint, mint), gt(tokenPrices.updatedAt, before(FRESH_MS, now))));
    if (current) {
      return current.priceUsd;
    }
  }
  const covering = await tx
    .select({ timeframe: candles.timeframe, close: candles.close })
    .from(candles)
    .where(
      and(
        eq(candles.mint, mint),
        lte(candles.bucketStart, at),
        or(
          ...CANDLE_TIMEFRAMES.map((timeframe) =>
            and(
              eq(candles.timeframe, timeframe),
              gt(candles.bucketStart, before(CANDLE_MS[timeframe], at)),
            ),
          ),
        ),
      ),
    );
  // The list goes from short to long, so the first one found is the closest to the moment.
  for (const timeframe of CANDLE_TIMEFRAMES) {
    const candle = covering.find((row) => row.timeframe === timeframe);
    if (candle) {
      return candle.close;
    }
  }
  return null;
}
