// Starts the API: `bun run dev` locally, `bun run start` in production.
import { createDb } from "@repo/db";
import { createLogger, createRateLimit } from "@repo/server";
import { WS_PING_INTERVAL_MS } from "@repo/shared/ws";
import { createApp } from "./app";
import { type ApiEnv, readApiEnv } from "./env";
import { createPrivy } from "./providers/privy/privy";
import { createSolanaReader, createSolanaSender } from "./providers/solana/rpc";
import { createJupiterSwaps } from "./providers/swap/jupiter";
import { serveOptions } from "./server";
import { createBalanceService } from "./services/balances";
import { checkFeeWallet, type FeeSettings, feeSettings } from "./services/fees";
import { createPriceReader } from "./services/prices";
import { createSwapSubmit } from "./services/swap-submit";
import { createSwapService } from "./services/swaps";
import { createTokenService } from "./services/tokens";
import { createTxSender } from "./services/tx-sender";
import { createUsernameService } from "./services/usernames";
import { createUserService } from "./services/users";
import { createHub } from "./ws/hub";
import { forwardBalanceChanges } from "./ws/listen";
import { forwardPriceChanges } from "./ws/prices";

let env: ApiEnv;
try {
  env = readApiEnv();
} catch (error) {
  // The message says what to fix; a stack trace would only bury it.
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}

const solana = createSolanaReader({ url: env.SOLANA_RPC_URL });
let fees: FeeSettings;
try {
  // With fees on, a fee wallet that can't take USDC would make every trade fail, so stop here.
  fees = await feeSettings(env);
  await checkFeeWallet(fees, solana);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}

const logger = createLogger(env.LOG_LEVEL);
const database = createDb(env.DATABASE_URL);
const privy = createPrivy({ appId: env.PRIVY_APP_ID, appSecret: env.PRIVY_APP_SECRET });
const users = createUserService({ db: database.db, privy, logger });
const prices = createPriceReader(database.db);
const swaps = createSwapService({
  db: database.db,
  solana,
  // Jupiter's free plan takes one request a second from us, so every API call to it waits its turn.
  swaps: createJupiterSwaps({ apiKey: env.JUPITER_API_KEY, rateLimit: createRateLimit(1_000) }),
  fees,
  prices,
  limits: {
    tradingEnabled: env.TRADING_ENABLED,
    maxTradeUsd: env.MAX_TRADE_USD,
    minSolForFeesLamports: env.MIN_SOL_FOR_FEES_LAMPORTS,
    maxPriorityFeeMicroLamports: env.MAX_PRIORITY_FEE_MICROLAMPORTS,
  },
});
const hub = createHub({
  privy,
  userIdFor: async (privyDid) => (await users.getOrCreate(privyDid)).id,
  logger,
});
const sender = createTxSender({
  db: database.db,
  solana: createSolanaSender({ url: env.SOLANA_RPC_URL }),
  logger,
  sendsPerSecond: env.SOLANA_SENDS_PER_SECOND,
  publish: hub.sendToUser,
});
const tokens = createTokenService({ db: database.db });
const app = createApp({
  logger,
  corsOrigins: env.CORS_ORIGINS,
  tradingEnabled: env.TRADING_ENABLED,
  checkDatabase: database.ping,
  privy,
  users,
  usernames: createUsernameService({ db: database.db }),
  balances: createBalanceService({ solana, findToken: tokens.detail }),
  tokens,
  swaps,
  submits: createSwapSubmit({ db: database.db, sender }),
});
const heartbeat = setInterval(hub.heartbeat, WS_PING_INTERVAL_MS);
const forwarding = [
  forwardBalanceChanges({ listen: database.listen, hub, logger }),
  forwardPriceChanges({
    listen: database.listen,
    hub,
    logger,
    prices,
  }),
];
const server = Bun.serve(serveOptions({ app, hub, port: env.PORT }));
logger.info(
  {
    port: server.port,
    fees: fees.enabled ? `${fees.bps} bps` : "off",
    trading: env.TRADING_ENABLED ? "on" : "paused",
  },
  "API started",
);
sender.start();

// Hosts send SIGTERM before they replace the process: tell live connections to come back later,
// finish open requests, then close the pool.
async function shutdown(signal: NodeJS.Signals): Promise<void> {
  logger.info({ signal }, "API stopping");
  clearInterval(heartbeat);
  hub.closeAll();
  await Promise.all(forwarding.map((listener) => listener.stop()));
  await server.stop();
  await sender.stop();
  await database.close();
  process.exit(0);
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    shutdown(signal).catch((error: unknown) => {
      logger.error({ err: error }, "API did not stop cleanly");
      process.exit(1);
    });
  });
}
