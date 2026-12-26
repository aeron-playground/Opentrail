// A Solana server for tests: authorities live in memory, and nothing touches the network.
import type { HistoryEntry, Holdings, MintAuthorities, SolanaMints, SolanaWallets } from "./types";
import { HISTORY_PAGE } from "./wallets";

export type FakeSolanaMints = SolanaMints & {
  /** The authorities the fake answers with; a mint missing here is left out. */
  authorities: Map<string, MintAuthorities>;
  /** The mints asked for, one list per call. */
  calls: string[][];
  /** Makes the next calls fail, as if the server were down; null makes them work again. */
  failWith(error: Error | null): void;
};

export function createFakeSolanaMints(
  initial: Record<string, MintAuthorities> = {},
): FakeSolanaMints {
  const authorities = new Map(Object.entries(initial));
  const calls: string[][] = [];
  let failure: Error | null = null;
  return {
    authorities,
    calls,
    async getAuthorities(mints) {
      calls.push([...mints]);
      if (failure) {
        throw failure;
      }
      return new Map(
        mints.flatMap((mint) => {
          const found = authorities.get(mint);
          return found ? [[mint, found] as const] : [];
        }),
      );
    },
    failWith(error) {
      failure = error;
    },
  };
}

export type FakeSolanaWallets = SolanaWallets & {
  /** What each wallet holds. A wallet missing here holds nothing. */
  holdings: Map<string, Partial<Holdings>>;
  /** Each address' transactions, newest first. */
  history: Map<string, HistoryEntry[]>;
  transactions: Map<string, Record<string, unknown>>;
  /** Every question asked, like "getHistory made-up-wallet". */
  calls: string[];
  /** Decides for each question whether it fails; null makes everything work again. */
  failWhen(fails: ((call: string) => boolean) | null): void;
};

export function createFakeSolanaWallets(): FakeSolanaWallets {
  const holdings: FakeSolanaWallets["holdings"] = new Map();
  const history: FakeSolanaWallets["history"] = new Map();
  const transactions: FakeSolanaWallets["transactions"] = new Map();
  const calls: string[] = [];
  let fails: ((call: string) => boolean) | null = null;
  const asked = (call: string) => {
    calls.push(call);
    if (fails?.(call)) throw new Error("The Solana server answered 429");
  };
  return {
    holdings,
    history,
    transactions,
    calls,
    async getHoldings(wallet) {
      asked(`getHoldings ${wallet}`);
      return { slot: 0n, amounts: new Map(), accounts: [], ...holdings.get(wallet) };
    },
    async getHistory(address, { before } = {}) {
      asked(`getHistory ${address}`);
      const entries = history.get(address) ?? [];
      const start = before ? entries.findIndex(({ signature }) => signature === before) + 1 : 0;
      return entries.slice(start, start + HISTORY_PAGE);
    },
    async getTransaction(signature) {
      asked(`getTransaction ${signature}`);
      return transactions.get(signature) ?? null;
    },
    failWhen(next) {
      fails = next;
    },
  };
}
