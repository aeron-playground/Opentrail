// Balances: what a wallet holds on Solana right now, read through a short cache.
import { AppError } from "@repo/server";
import { type KnownToken, SOL, USDC } from "@repo/solana";
import type { SolanaReader } from "../providers/solana/types";

export type Balance = { token: KnownToken; amountRaw: bigint };
export type Balances = { balances: Balance[]; updatedAt: Date };

export type BalanceService = {
  /** USDC and SOL for the wallet, then the token asked for. At most `ttlMs` old. */
  forWallet(address: string, mint?: string): Promise<Balances>;
};

export type BalanceServiceDeps = {
  solana: SolanaReader;
  /** One of our tokens, listed or not; null when we don't know it. */
  findToken(mint: string): Promise<KnownToken | null>;
  now?: () => Date;
  // A screen polls every 5 s: many screens asking at once cost one read of Solana.
  ttlMs?: number;
  // Enough for every active wallet; the oldest entry goes first when it's full.
  maxEntries?: number;
};

export function createBalanceService({
  solana,
  findToken,
  now = () => new Date(),
  ttlMs = 5_000,
  maxEntries = 10_000,
}: BalanceServiceDeps): BalanceService {
  const cache = new Map<string, { at: number; balances: Promise<Balances> }>();

  // Only our own tokens: anything else would let people use us to read any token on Solana.
  async function ourToken(mint: string): Promise<KnownToken> {
    const token = await findToken(mint);
    if (token === null) {
      throw new AppError("TOKEN_NOT_SUPPORTED");
    }
    return { mint: token.mint, symbol: token.symbol, decimals: token.decimals };
  }

  async function read(address: string, extraMint: string | null): Promise<Balances> {
    const held = [USDC, SOL, ...(extraMint === null ? [] : [await ourToken(extraMint)])];
    const balances = await Promise.all(
      held.map(async (token) => ({
        token,
        amountRaw:
          token === SOL
            ? await solana.getSolBalance(address)
            : await solana.getTokenBalance(address, token.mint),
      })),
    );
    return { balances, updatedAt: now() };
  }

  return {
    forWallet(address, mint) {
      const at = now().getTime();
      // USDC and SOL are always in the answer, so asking for them changes nothing.
      const extraMint = mint === undefined || mint === USDC.mint || mint === SOL.mint ? null : mint;
      const key = `${address}:${extraMint ?? ""}`;
      const cached = cache.get(key);
      // A read in flight counts too, so two screens asking at once share it.
      if (cached && at - cached.at < ttlMs) {
        return cached.balances;
      }
      const balances = read(address, extraMint);
      cache.delete(key);
      cache.set(key, { at, balances });
      if (cache.size > maxEntries) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) {
          cache.delete(oldest);
        }
      }
      // A failed read isn't kept: the next request tries Solana again.
      balances.catch(() => {
        if (cache.get(key)?.balances === balances) {
          cache.delete(key);
        }
      });
      return balances;
    },
  };
}
