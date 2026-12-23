// Limits and rules every app agrees on. Money is bigint in micro-USDC (ADR 0009).

/** One dollar in micro-USDC. */
export const MICRO_USDC_PER_USD = 1_000_000n;

/** The smallest trade: $1. The largest is a server setting, so it can change without a release. */
export const MIN_TRADE_MICRO_USDC = MICRO_USDC_PER_USD;

/** Basis points in a whole: 1 bp is 0.01%. */
export const BPS_PER_WHOLE = 10_000n;

/** The platform fee: 10 bps, which is 0.1% of each trade (ADR 0005). */
export const FEE_BPS = 10n;

/** How far the price may move before a trade fails, in basis points. */
export const SLIPPAGE_BPS = { min: 10, usual: 50, warnAbove: 100, max: 300 } as const;

/** From this price impact on, in basis points, the app warns. */
export const IMPACT_WARN_BPS = 100;

/** From this price impact on, in basis points, a trade needs a second yes. */
export const HIGH_IMPACT_BPS = 500;

/** The SOL a wallet needs to trade, in lamports: 0.005 SOL. */
export const SOL_FEE_RESERVE_LAMPORTS = 5_000_000n;

/** The app warns below 0.01 SOL, and selling SOL keeps it: one trade uses at most 0.0045. */
export const SOL_LOW_LAMPORTS = 10_000_000n;

/**
 * Usernames: 3–20 characters of a–z, 0–9 and _, starting with a letter. They're compared
 * without case, so check the lowercased name.
 */
export const USERNAME_PATTERN = /^[a-z][a-z0-9_]{2,19}$/;

/** A username can change once in this many days. Choosing it the first time counts as a change. */
export const USERNAME_CHANGE_DAYS = 30;

/** Where the API's live updates WebSocket answers. The protocol is in `@repo/shared/ws`. */
export const WS_PATH = "/v1/ws";
