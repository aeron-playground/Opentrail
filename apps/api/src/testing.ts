// Helpers for this app's tests. Never import this from app code.
import { createLogger, type Logger } from "@repo/server";
import { buildSwapTransaction, SOL, USDC } from "@repo/solana";
import {
  type Blockhash,
  generateKeyPairSigner,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  getSignatureFromTransaction,
  getTransactionDecoder,
  signTransaction,
} from "@solana/kit";
import type { AppDeps } from "./app";
import { createFakePrivy } from "./providers/privy/fake";
import { fakeRoute } from "./providers/swap/fake";

// An app that works without a database or Privy: health is up, and nobody is signed in.
// Tests override the parts they exercise.
export function testAppDeps(overrides: Partial<AppDeps> = {}): AppDeps {
  return {
    logger: createLogger("silent"),
    corsOrigins: [],
    tradingEnabled: true,
    checkDatabase: async () => {},
    privy: createFakePrivy(),
    users: { getOrCreate: () => Promise.reject(new Error("This test has no user service")) },
    usernames: {
      availability: () => Promise.reject(new Error("This test has no username service")),
      suggest: () => Promise.reject(new Error("This test has no username service")),
      change: () => Promise.reject(new Error("This test has no username service")),
      changeableAt: () => null,
    },
    balances: { forWallet: () => Promise.reject(new Error("This test has no balance service")) },
    tokens: {
      listed: () => Promise.reject(new Error("This test has no token service")),
      detail: () => Promise.reject(new Error("This test has no token service")),
      candles: () => Promise.reject(new Error("This test has no token service")),
    },
    swaps: { quote: () => Promise.reject(new Error("This test has no swap service")) },
    submits: {
      submit: () => Promise.reject(new Error("This test has no submit service")),
      get: () => Promise.reject(new Error("This test has no submit service")),
    },
    ...overrides,
  };
}

// A logger that keeps its lines in memory, so tests can check what was logged.
export function capturedLogger(): { logger: Logger; lines: Record<string, unknown>[] } {
  const lines: Record<string, unknown>[] = [];
  const logger = createLogger("debug", {
    write: (line) => {
      lines.push(JSON.parse(line));
    },
  });
  return { logger, lines };
}

// Hands out the given names in order, for tests that need usernames to clash.
export function namesInOrder(...names: string[]): () => string {
  let next = 0;
  return () => {
    const name = names[next];
    next += 1;
    if (name === undefined) {
      throw new Error("The test ran out of usernames");
    }
    return name;
  };
}

// A trade built and signed like a real one, by a throwaway key that holds nothing.
export async function signedTrade() {
  const person = await generateKeyPairSigner();
  const built = await buildSwapTransaction({
    side: "buy",
    fee: null,
    parts: fakeRoute({
      inputMint: USDC.mint,
      outputMint: SOL.mint,
      amountRaw: 1n,
      slippageBps: 50,
      userPublicKey: person.address,
      maxAccounts: 54,
    }).parts,
    computeUnitLimit: 50_000,
    priorityMicroLamports: 0n,
    payer: person.address,
    lifetime: {
      blockhash: person.address as string as Blockhash,
      lastValidBlockHeight: 1_000n,
    },
    lookupTables: {},
  });
  if (!built.fits) throw new Error("the test trade should fit");
  const transaction = await signTransaction(
    [person.keyPair],
    getTransactionDecoder().decode(getBase64Encoder().encode(built.base64)),
  );
  return {
    wallet: person.address,
    unsigned: built.base64,
    signed: getBase64EncodedWireTransaction(transaction),
    signature: getSignatureFromTransaction(transaction) as string,
    messageHash: built.messageHash,
  };
}
export type SignedTrade = Awaited<ReturnType<typeof signedTrade>>;
