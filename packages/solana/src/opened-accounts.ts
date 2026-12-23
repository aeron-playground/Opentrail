import type { Address, Instruction } from "@solana/kit";
import {
  ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
  CLOSE_ACCOUNT_DISCRIMINATOR,
} from "@solana-program/token";
import { type TokenProgram, tokenProgramAt } from "./mints";
import type { SwapParts } from "./transaction";

export type OpenedTokenAccount = { account: Address; tokenProgram: TokenProgram };

/**
 * The token accounts a swap opens and leaves open: the one for the token it brings, and one for
 * each token the route stops at. Opening one that's already there does nothing and costs nothing.
 */
export function openedTokenAccounts({
  setup,
  cleanup,
}: Pick<SwapParts, "setup" | "cleanup">): OpenedTokenAccount[] {
  const closed = new Set(cleanup.map(closedAccount));
  const opened = new Map<Address, OpenedTokenAccount>();
  for (const step of setup) {
    const found = openedAccount(step);
    if (found !== null && !closed.has(found.account)) {
      opened.set(found.account, found);
    }
  }
  return [...opened.values()];
}

// Create is no data or 0, and "create if it isn't there" is 1. Both name the same accounts.
function openedAccount({ programAddress, accounts, data }: Instruction): OpenedTokenAccount | null {
  if (programAddress !== ASSOCIATED_TOKEN_PROGRAM_ADDRESS || (data?.[0] ?? 0) > 1) {
    return null;
  }
  const account = accounts?.[1]?.address;
  const tokenProgram = tokenProgramAt(accounts?.[5]?.address ?? "");
  return account === undefined || tokenProgram === null ? null : { account, tokenProgram };
}

function closedAccount({ programAddress, accounts, data }: Instruction): Address | undefined {
  return tokenProgramAt(programAddress) !== null && data?.[0] === CLOSE_ACCOUNT_DISCRIMINATOR
    ? accounts?.[0]?.address
    : undefined;
}
