import type { RateLimit } from "@repo/server";
import { SOL, TOKEN_PROGRAMS } from "@repo/solana";
import { z } from "zod";
import { createSolanaCall, type SolanaOptions } from "./call";
import type { SolanaWallets } from "./types";

const COMMITMENT = "confirmed";
// The most a Solana server lists in one answer.
export const HISTORY_PAGE = 1_000;

const Slot = z.number().int().nonnegative();
const context = z.object({ slot: Slot });

// int() refuses numbers above 2^53, which JSON may have rounded: 9 million SOL.
const BalanceSchema = z.object({ context, value: z.number().int().nonnegative() });

const TokenAccountsSchema = z.object({
  context,
  value: z.array(
    z.object({
      pubkey: z.string(),
      account: z.object({
        data: z.object({
          parsed: z.object({
            info: z.object({
              mint: z.string(),
              tokenAmount: z.object({ amount: z.string().regex(/^\d+$/) }),
            }),
          }),
        }),
      }),
    }),
  ),
});

const HistorySchema = z.array(z.object({ signature: z.string(), slot: Slot }));

// The inbox reads it later, as it reads a webhook delivery.
const TransactionSchema = z.looseObject({}).nullable();

export type SolanaWalletsOptions = SolanaOptions & {
  // One wallet takes three calls or more, and providers limit calls per second.
  rateLimit: RateLimit;
};

export function createSolanaWallets({
  rateLimit,
  ...options
}: SolanaWalletsOptions): SolanaWallets {
  const callNow = createSolanaCall(options);
  const call: typeof callNow = (...question) => rateLimit(() => callNow(...question));

  return {
    async getHoldings(wallet) {
      const [balance, ...tokens] = await Promise.all([
        call("getBalance", [wallet, { commitment: COMMITMENT }], BalanceSchema),
        ...Object.values(TOKEN_PROGRAMS).map((programId) =>
          call(
            "getTokenAccountsByOwner",
            [wallet, { programId }, { encoding: "jsonParsed", commitment: COMMITMENT }],
            TokenAccountsSchema,
          ),
        ),
      ]);
      const accounts = tokens.flatMap(({ value }) =>
        value.map(({ pubkey, account }) => {
          const { mint, tokenAmount } = account.data.parsed.info;
          return { address: pubkey, mint, amount: BigInt(tokenAmount.amount) };
        }),
      );
      const amounts = new Map<string, bigint>();
      for (const { mint, amount } of [
        { mint: SOL.mint, amount: BigInt(balance.value) },
        ...accounts,
      ]) {
        if (amount > 0n) amounts.set(mint, (amounts.get(mint) ?? 0n) + amount);
      }
      const slots = [balance, ...tokens].map((answer) => answer.context.slot);
      return {
        slot: BigInt(Math.min(...slots)),
        amounts,
        accounts: accounts.map(({ address, mint }) => ({ address, mint })),
      };
    },

    async getHistory(address, { before } = {}) {
      const options = { limit: HISTORY_PAGE, commitment: COMMITMENT, ...(before && { before }) };
      const entries = await call("getSignaturesForAddress", [address, options], HistorySchema);
      return entries.map(({ signature, slot }) => ({ signature, slot: BigInt(slot) }));
    },

    getTransaction(signature) {
      const options = {
        encoding: "json",
        maxSupportedTransactionVersion: 1,
        commitment: COMMITMENT,
      };
      return call("getTransaction", [signature, options], TransactionSchema);
    },
  };
}
