import type { Logger } from "@repo/server";
import { associatedTokenAddress, isSolanaAddress, USDC } from "@repo/solana";
import type { HeliusWebhooks } from "../providers/helius/types";
import type { WatchList } from "../watch-list";
import type { Job } from "./scheduler";

export const SYNC_EVERY_MS = 30_000;
// Each edit costs Helius credits, so one edit takes many people: 5,000 addresses, two for each.
const BATCH_SIZE = 2_500;

export type SyncWebhookAddressesDeps = {
  watchList: WatchList;
  helius: HeliusWebhooks;
  logger: Logger;
};

// Helius only delivers transactions that name an address it watches, so each new user's wallet is
// added to our webhook. So is their USDC account: a deposit into it doesn't have to name the wallet.
// A run with no new users makes no call to Helius.
export function syncWebhookAddressesJob({
  watchList,
  helius,
  logger,
}: SyncWebhookAddressesDeps): Job {
  return {
    name: "sync-webhook-addresses",
    everyMs: SYNC_EVERY_MS,
    run: async () => {
      const unwatched = await watchList.unwatched(BATCH_SIZE);
      if (unwatched.length === 0) {
        return;
      }
      const added: string[] = [];
      const addresses: string[] = [];
      for (const { userId, walletAddress } of unwatched) {
        if (!isSolanaAddress(walletAddress)) {
          // Left out, because one bad address could make Helius refuse the whole edit.
          logger.warn({ userId }, "a wallet can't be watched: its address isn't valid");
          continue;
        }
        addresses.push(walletAddress, await usdcAccountOf(walletAddress));
        added.push(userId);
      }
      if (added.length === 0) {
        return;
      }
      const watching = await helius.addAddresses(addresses);
      // Only after Helius said yes: if marking fails, the next run adds them again, which is safe.
      await watchList.markWatched(added);
      logger.info({ added: added.length, watching }, "wallets added to the Helius webhook");
    },
  };
}

const usdcAccountOf = (owner: string) =>
  associatedTokenAddress({ owner, mint: USDC.mint, tokenProgram: "spl-token" });
