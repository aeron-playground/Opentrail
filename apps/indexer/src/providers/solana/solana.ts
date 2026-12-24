import { tokenProgramAt } from "@repo/solana";
import { z } from "zod";
import { createSolanaCall, type SolanaOptions } from "./call";
import type { MintAuthorities, SolanaMints } from "./types";

// A Solana server returns at most this many accounts per call.
export const MAX_ACCOUNTS_PER_CALL = 100;

const AccountsSchema = z.object({ value: z.array(z.unknown()) });

// A token mint, as the server writes it with jsonParsed. An authority is absent or null once
// revoked.
const MintAccountSchema = z.object({
  owner: z.string().refine((owner) => tokenProgramAt(owner) !== null),
  data: z.object({
    parsed: z.object({
      type: z.literal("mint"),
      info: z.object({
        mintAuthority: z.string().nullish(),
        freezeAuthority: z.string().nullish(),
      }),
    }),
  }),
});

export function createSolanaMints(options: SolanaOptions): SolanaMints {
  const call = createSolanaCall(options);
  return {
    async getAuthorities(mints) {
      const found = new Map<string, MintAuthorities>();
      for (let start = 0; start < mints.length; start += MAX_ACCOUNTS_PER_CALL) {
        const batch = mints.slice(start, start + MAX_ACCOUNTS_PER_CALL);
        const { value: accounts } = await call(
          "getMultipleAccounts",
          [batch, { encoding: "jsonParsed", commitment: "confirmed" }],
          AccountsSchema,
        );
        // The server answers in the order asked, with null for an account that doesn't exist.
        batch.forEach((mint, index) => {
          const account = MintAccountSchema.safeParse(accounts[index]);
          if (account.success) {
            const { mintAuthority, freezeAuthority } = account.data.data.parsed.info;
            found.set(mint, {
              mintAuthorityRevoked: mintAuthority == null,
              freezeAuthorityRevoked: freezeAuthority == null,
            });
          }
        });
      }
      return found;
    },
  };
}
