import { describe, expect, test } from "bun:test";
import { solanaCallGapMs } from "./call";

describe("solanaCallGapMs", () => {
  test.each([
    "https://api.mainnet-beta.solana.com",
    "https://api.mainnet-beta.solana.com/",
    "https://api.devnet.solana.com",
  ])("stays below 10 calls in 10 seconds on Solana's public servers: %s", (rpcUrl) => {
    expect(10 * solanaCallGapMs(rpcUrl)).toBeGreaterThan(10_000);
  });

  test.each([
    "https://mainnet.helius-rpc.com/?api-key=made-up",
    "http://localhost:8899",
    "https://not-solana.com",
    "https://example.com/api.mainnet-beta.solana.com",
  ])("takes at most 4 calls a second anywhere else: %s", (rpcUrl) => {
    expect(solanaCallGapMs(rpcUrl)).toBe(250);
  });
});
