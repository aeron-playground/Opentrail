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
// Per wallet and check, so one that's flooded with transactions leaves calls for the others.
export const MAX_FETCHED = 100;
export const MAX_HISTORY_PAGES = 10;

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
// Long enough for a message that's on its way, and for the inbox to work through what was found.
const SOON_MS = 5 * MINUTE_MS;
const BREAK_AFTER_FAILURE_MS = 10 * MINUTE_MS;
// Then it's the server that's down, not one wallet that's odd.
const MAX_FAILURES_IN_A_ROW = 3;

export type ReconcileWalletsDeps = {
  walletBook: WalletBook;
  inbox: Pick<Inbox, "save">;
  solana: SolanaWallets;
  logger: Logger;
  now?: () => number;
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
  // Wallets whose check failed, until when. Else they'd stay first in line and block the others.
  const onBreak = new Map<string, number>();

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
      const right = { completeToSlot: holdings.slot, differsSince: null };
      return walletBook.save(userId, { ...nextCheckIn(DAY_MS), ...right });
    }

    const { found, isAll } = await fetchMissing(wallet, mints, holdings.accounts);
    const wrong = { completeToSlot, differsSince: wallet.differsSince ?? asOf };
    if (found > 0) {
      logger.info({ userId, found }, "missing transactions found");
      return walletBook.save(userId, { ...nextCheckIn(isAll ? SOON_MS : 0), ...wrong });
    }
    if (asOf.getTime() - wrong.differsSince.getTime() < SOON_MS) {
      return walletBook.save(userId, { ...nextCheckIn(SOON_MS), ...wrong });
    }
    // Every change on the chain has a transaction, so this is a mistake of ours to look into.
    logger.warn({ userId, mints }, "the ledger differs from the chain");
    return walletBook.save(userId, { ...nextCheckIn(DAY_MS), ...wrong });
  }

  // Puts what's missing into the inbox, oldest first, and says how many and if that was all.
  async function fetchMissing(wallet: DueWallet, mints: string[], accounts: Holdings["accounts"]) {
    const entries: HistoryEntry[] = [];
    for (const address of await addressesToSearch(wallet.walletAddress, mints, accounts)) {
      entries.push(...(await readHistory(address, wallet.completeToSlot)));
    }
    // Newest first per address, so turned around before sorting keeps the order within a slot.
    entries.reverse().sort((a, b) => (a.slot < b.slot ? -1 : a.slot > b.slot ? 1 : 0));
    const signatures = [...new Set(entries.map(({ signature }) => signature))];
    const missing = await walletBook.unknown(wallet.userId, signatures);
    let found = 0;
    for (const signature of missing.slice(0, MAX_FETCHED)) {
      const payload = await solana.getTransaction(signature);
      if (payload) found += await inbox.save("solana", [{ signature, payload }]);
    }
    return { found, isAll: missing.length <= MAX_FETCHED };
  }

  async function readHistory(address: string, after: bigint | null): Promise<HistoryEntry[]> {
    const entries: HistoryEntry[] = [];
    for (let page = 0; page < MAX_HISTORY_PAGES; page++) {
      const before = entries.at(-1)?.signature;
      const next = await solana.getHistory(address, before === undefined ? {} : { before });
      entries.push(...next);
      const oldest = next.at(-1);
      if (next.length < HISTORY_PAGE || (oldest && after !== null && oldest.slot <= after)) break;
    }
    return after === null ? entries : entries.filter(({ slot }) => slot > after);
  }

  return {
    name: "reconcile-wallets",
    everyMs: RECONCILE_EVERY_MS,
    run: async () => {
      for (const [userId, until] of onBreak) if (until <= now()) onBreak.delete(userId);
      const startedAt = now();
      let failures = 0;
      const due = await walletBook.due({ limit: WALLETS_PER_RUN, skip: [...onBreak.keys()] });
      for (const wallet of due) {
        if (now() - startedAt >= RUN_FOR_MS) return;
        try {
          await check(wallet);
          failures = 0;
        } catch (error) {
          const { userId } = wallet;
          onBreak.set(userId, now() + BREAK_AFTER_FAILURE_MS);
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
