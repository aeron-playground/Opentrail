import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { type DbHandle, users } from "@repo/db";
import { createTestDb } from "@repo/db/testing";
import { createFakeHelius } from "../providers/helius/fake";
import { capturedLogger, insertUser } from "../testing";
import { createWatchList, type WatchList } from "../watch-list";
import { syncWebhookAddressesJob } from "./sync-webhook-addresses";

// Real mainnet wallets with their USDC accounts, from the fixtures (public data).
const A = {
  wallet: "8Xn4YW9vTrW3MXkLdT2vbxd3ykcpMQK5iy9RuD146H6y",
  usdc: "7L4NtBrLDAjmpJVuqqBcu2Njk6xrfhmvQWaFox5Vjqq",
};
const B = {
  wallet: "7uTT8Xi5RWXzy7h9XL244GRgEycDYDhLjr3ZyNdXi8pZ",
  usdc: "4nvJ5zWdVspxJiNZzB127U6amPH98SFFkBx2JZrAduia",
};

let handle: DbHandle;
let watchList: WatchList;

beforeAll(async () => {
  handle = await createTestDb("indexer");
  watchList = createWatchList(handle.db);
});

afterAll(async () => {
  await handle.close();
});

beforeEach(async () => {
  await handle.db.delete(users);
});

describe("syncWebhookAddressesJob", () => {
  test("adds new users' wallets and USDC accounts in one edit, and marks them watched", async () => {
    await insertUser(handle.db, A.wallet);
    await insertUser(handle.db, B.wallet);
    const helius = createFakeHelius();
    const { logger, lines } = capturedLogger();

    await syncWebhookAddressesJob({ watchList, helius, logger }).run();

    expect(helius.edits).toEqual([[A.wallet, A.usdc, B.wallet, B.usdc]]);
    expect(await watchList.unwatched(10)).toEqual([]);
    expect(lines).toContainEqual(
      expect.objectContaining({
        msg: "wallets added to the Helius webhook",
        added: 2,
        watching: 4,
      }),
    );
  });

  test("marks nobody when Helius fails, so the next run tries again", async () => {
    await insertUser(handle.db, A.wallet);
    const helius = createFakeHelius();
    const job = syncWebhookAddressesJob({ watchList, helius, logger: capturedLogger().logger });

    helius.failWith(new Error("Helius is down"));
    await expect(job.run()).rejects.toThrow("Helius is down");
    expect(await watchList.unwatched(10)).toHaveLength(1);

    helius.failWith(null);
    await job.run();
    expect(helius.edits).toEqual([[A.wallet, A.usdc]]);
    expect(await watchList.unwatched(10)).toEqual([]);
  });

  test("a wallet address that can't be right only stops that person", async () => {
    const broken = await insertUser(handle.db, "MadeUpBrokenWallet");
    const helius = createFakeHelius();
    const { logger, lines } = capturedLogger();
    const job = syncWebhookAddressesJob({ watchList, helius, logger });

    await job.run();
    expect(helius.edits).toEqual([]);

    await insertUser(handle.db, A.wallet);
    await job.run();
    expect(helius.edits).toEqual([[A.wallet, A.usdc]]);
    expect((await watchList.unwatched(10)).map(({ userId }) => userId)).toEqual([broken]);
    expect(lines).toContainEqual(
      expect.objectContaining({
        level: "warn",
        msg: "a wallet can't be watched: its address isn't valid",
        userId: broken,
      }),
    );
    expect(JSON.stringify(lines)).not.toContain("MadeUpBrokenWallet");
  });

  test("one edit never has more than 5,000 addresses", async () => {
    const asked: number[] = [];
    const list: WatchList = {
      unwatched: async (limit) => {
        asked.push(limit);
        return [];
      },
      markWatched: async () => {},
    };
    const { logger } = capturedLogger();
    await syncWebhookAddressesJob({ watchList: list, helius: createFakeHelius(), logger }).run();
    expect(asked).toEqual([2_500]);
  });

  test("calls Helius only when there's someone to add", async () => {
    const helius = createFakeHelius();
    helius.failWith(new Error("Helius was called"));
    const { logger, lines } = capturedLogger();

    await syncWebhookAddressesJob({ watchList, helius, logger }).run();

    expect(lines).toEqual([]);
  });
});
