// What the indexer asks of a Solana server. Everything else about its API stays behind this
// type, so tests can swap in the fake.
export type MintAuthorities = {
  // No one can create more of the token.
  mintAuthorityRevoked: boolean;
  // No one can freeze a holder's tokens.
  freezeAuthorityRevoked: boolean;
};

export type SolanaMints = {
  /** Each mint's authorities, read from the chain. An account that isn't a token mint is left out. */
  getAuthorities(mints: readonly string[]): Promise<Map<string, MintAuthorities>>;
};

export type Holdings = {
  // The oldest slot of the answers this was put together from: up to here, it's complete.
  slot: bigint;
  // Per mint, over all accounts, without zeros. Wrapped SOL counts as SOL, under the wSOL mint.
  amounts: Map<string, bigint>;
  // Every open token account, also the empty ones.
  accounts: { address: string; mint: string }[];
};

export type HistoryEntry = { signature: string; slot: bigint };

export type SolanaWallets = {
  getHoldings(wallet: string): Promise<Holdings>;
  /**
   * One page of an address' transactions, newest first; `before` goes on after a signature. A
   * wallet's own history leaves out transfers that only name its token accounts.
   */
  getHistory(address: string, options?: { before?: string }): Promise<HistoryEntry[]>;
  /** Shaped like a Helius "raw" delivery. Null when the server doesn't have it. */
  getTransaction(signature: string): Promise<Record<string, unknown> | null>;
};
