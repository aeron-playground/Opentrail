/** A transaction's page on Solscan, where anyone can check what happened on Solana. */
export const explorerUrl = (signature: string) =>
  `https://solscan.io/tx/${encodeURIComponent(signature)}`;
