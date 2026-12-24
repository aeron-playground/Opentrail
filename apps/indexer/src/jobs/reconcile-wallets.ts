import type { Logger } from "@repo/server";
import { associatedTokenAddress, TOKEN_PROGRAM_NAMES } from "@repo/solana";
import type { Inbox } from "../inbox";
import { withoutValues } from "../lib/safe-error";
import type { HistoryEntry, Holdings, SolanaWallets } from "../providers/solana/types";
import { HISTORY_PAGE } from "../providers/solana/wallets";
import type { DueWallet, WalletBook } from "../wallet-book";
import type { Job } from "./scheduler";

export const RECONCILE_EVERY_MS = 30_000;
export const WALLETS_PER_RUN = 20;
// The indexer finishes a run before it stops, so after this long no other wallet is started.
const RUN_FOR_MS = 30_000;
// Per wallet and check, so one with very many tokens or transactions leaves calls for the others.
// The next check goes on where this one stopped.
export const MAX_FETCHED = 100;
export const MAX_HISTORY_CALLS = 50;
// Per address.
export const MAX_HISTORY_PAGES = 10;

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
// Long enough for a message that's on its way, and for the inbox to work through what was found.
const SOON_MS = 5 * MINUTE_MS;
// The break after a failed check doubles each time, up to the longest one.
const FIRST_BREAK_MS = 10 * MINUTE_MS;
const LONGEST_BREAK_MS = 4 * 60 * MINUTE_MS;
// Then it's the server that's down, not one wallet or transaction that's odd.
const MAX_FAILURES_IN_A_ROW = 3;

export type ReconcileWalletsDeps = {
  walletBook: WalletBook;
  inbox: Pick<Inbox, "save">;
  solana: SolanaWallets;
  logger: Logger;
  now?: () => number;
};

// How far the search for one wallet's missing transactions got. It can take several checks.
type Search = {
  // Addresses with nothing left to fetch.
  done: Set<string>;
  // Signatures asked for, whatever the answer, so that an odd one doesn't block those after it.
  asked: Set<string>;
  found: number;
  failed: number;
};

// Webhooks can get lost, and some deposits never name the wallet. So each wallet is compared with
// the chain from time to time. Only when the two differ is its history read for what's missing.
export function reconcileWalletsJob({
  walletBook,
  inbox,
  solana,
  logger,
  now = Date.now,
}: ReconcileWalletsDeps): Job {
  // Wallets whose check failed. Else they'd stay first in line and block the others.
  const breaks = new Map<string, { until: number; ms: number }>();
  // In memory: after a restart, a search starts over, and what it had found is already saved.
  const searches = new Map<string, Search>();

  async function check(wallet: DueWallet): Promise<void> {
    const { userId, asOf, completeToSlot } = wallet;
    const holdings = await solana.getHoldings(wallet.walletAddress);
    const mints = differingMints(
      holdings.amounts,
      await walletBook.holdings(userId, holdings.slot),
    );
    const nextCheckIn = (ms: number) => ({
      checkedAt: asOf,
      nextCheckAt: new Date(asOf.getTime() + ms),
    });
    if (mints.length === 0) {
      searches.delete(userId);
      const right = { completeToSlot: holdings.slot, differsSince: null };
      return walletBook.save(userId, { ...nextCheckIn(DAY_MS), ...right });
    }

    const wrong = { completeToSlot, differsSince: wallet.differsSince ?? asOf };
    const search = searches.get(userId) ?? {
      done: new Set(),
      asked: new Set(),
      found: 0,
      failed: 0,
    };
    searches.set(userId, search);
    const isFinished = await searchOn(search, wallet, mints, holdings.accounts);
    if (!isFinished) {
      return walletBook.save(userId, { ...nextCheckIn(0), ...wrong });
    }
    searches.delete(userId);
    if (search.found > 0) {
      logger.info({ userId, found: search.found }, "missing transactions found");
      return walletBook.save(userId, { ...nextCheckIn(SOON_MS), ...wrong });
    }
    if (search.failed > 0) {
      throw new Error("Some missing transactions couldn't be fetched");
    }
    if (completeToSlot !== null) {
      // Two lost transactions can cancel out, so it may only have looked right back then. If a
      // message on its way doesn't explain it, the next search starts from the beginning.
      return walletBook.save(userId, { ...nextCheckIn(SOON_MS), ...wrong, completeToSlot: null });
    }
    if (asOf.getTime() - wrong.differsSince.getTime() < SOON_MS) {
      return walletBook.save(userId, { ...nextCheckIn(SOON_MS), ...wrong });
    }
    // Every change on the chain has a transaction, so this is a mistake of ours to look into.
    logger.warn({ userId, mints }, "the ledger differs from the chain");
    return walletBook.save(userId, { ...nextCheckIn(DAY_MS), ...wrong });
  }

  // Goes on with a search, as far as one check may go, and says whether that was the end of it.
  async function searchOn(
    search: Search,
    wallet: DueWallet,
    mints: string[],
    accounts: Holdings["accounts"],
  ): Promise<boolean> {
    const all = await addressesToSearch(wallet.walletAddress, mints, accounts);
    const left = all.filter((address) => !search.done.has(address));
    const read: string[] = [];
    const entries: HistoryEntry[] = [];
    let calls = 0;
    for (const address of left) {
      if (calls >= MAX_HISTORY_CALLS) break;
      const history = await readHistory(address, wallet.completeToSlot);
      entries.push(...history.entries);
      calls += history.pages;
      read.push(address);
    }
    // Newest first per address, so turned around before sorting keeps the order within a slot.
    entries.reverse().sort((a, b) => (a.slot < b.slot ? -1 : a.slot > b.slot ? 1 : 0));
    const signatures = [...new Set(entries.map(({ signature }) => signature))];
    const unknown = await walletBook.unknown(wallet.userId, signatures);
    const missing = unknown.filter((signature) => !search.asked.has(signature));
    await fetchInto(search, wallet.userId, missing.slice(0, MAX_FETCHED));
    if (missing.length > MAX_FETCHED) return false;
    for (const address of read) search.done.add(address);
    return read.length === left.length;
  }

  async function fetchInto(search: Search, userId: string, signatures: string[]): Promise<void> {
    let failures = 0;
    for (const signature of signatures) {
      search.asked.add(signature);
      try {
        const payload = await solana.getTransaction(signature);
        if (payload) search.found += await inbox.save("solana", [{ signature, payload }]);
        failures = 0;
      } catch (error) {
        search.failed += 1;
        failures += 1;
        if (failures === MAX_FAILURES_IN_A_ROW) throw error;
        logger.warn(
          { err: withoutValues(error), userId, signature },
          "a missing transaction couldn't be fetched; it will be tried again",
        );
      }
    }
  }

  async function readHistory(address: string, after: bigint | null) {
    const entries: HistoryEntry[] = [];
    let pages = 0;
    while (pages < MAX_HISTORY_PAGES) {
      const before = entries.at(-1)?.signature;
      const next = await solana.getHistory(address, before === undefined ? {} : { before });
      entries.push(...next);
      pages += 1;
      const oldest = next.at(-1);
      if (next.length < HISTORY_PAGE || (oldest && after !== null && oldest.slot <= after)) break;
    }
    return { pages, entries: entries.filter(({ slot }) => after === null || slot > after) };
  }

  return {
    name: "reconcile-wallets",
    everyMs: RECONCILE_EVERY_MS,
    run: async () => {
      const startedAt = now();
      const skip = [...breaks].filter(([, { until }]) => until > startedAt).map(([id]) => id);
      let failures = 0;
      const due = await walletBook.due({ limit: WALLETS_PER_RUN, skip });
      for (const wallet of due) {
        if (now() - startedAt >= RUN_FOR_MS) return;
        try {
          await check(wallet);
          breaks.delete(wallet.userId);
          failures = 0;
        } catch (error) {
          const { userId } = wallet;
          const last = breaks.get(userId)?.ms;
          const ms = last ? Math.min(last * 2, LONGEST_BREAK_MS) : FIRST_BREAK_MS;
          breaks.set(userId, { until: now() + ms, ms });
          logger.warn(
            { err: withoutValues(error), userId },
            "a wallet couldn't be checked; it will be tried again",
          );
          failures += 1;
          if (failures === MAX_FAILURES_IN_A_ROW) return;
        }
      }
    },
  };
}

function differingMints(chain: Map<string, bigint>, ledger: Map<string, bigint>): string[] {
  const mints = new Set([...chain.keys(), ...ledger.keys()]);
  return [...mints].filter((mint) => (chain.get(mint) ?? 0n) !== (ledger.get(mint) ?? 0n)).sort();
}

// The wallet, and the accounts of the tokens that differ: a transfer into one of those doesn't
// have to name the wallet. An account that was closed since still has its history.
async function addressesToSearch(
  owner: string,
  mints: string[],
  accounts: Holdings["accounts"],
): Promise<string[]> {
  const addresses = [owner];
  for (const mint of mints) {
    const open = accounts.filter((account) => account.mint === mint);
    addresses.push(...open.map(({ address }) => address));
    if (open.length > 0) continue;
    for (const tokenProgram of TOKEN_PROGRAM_NAMES) {
      addresses.push(await associatedTokenAddress({ owner, mint, tokenProgram }));
    }
  }
  return addresses;
}
