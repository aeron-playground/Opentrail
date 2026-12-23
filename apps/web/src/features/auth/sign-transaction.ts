type Sign<W> = (input: {
  transaction: Uint8Array;
  wallet: W;
}) => Promise<{ signedTransaction: Uint8Array }>;

/** Signs a transaction (base64) with the wallet at this address, and gives it back signed. */
export async function signWithWallet<W extends { address: string }>(
  transaction: string,
  address: string,
  { wallets, sign }: { wallets: readonly W[]; sign: Sign<W> },
): Promise<string> {
  // Someone can have more wallets here, such as a browser extension's.
  const wallet = wallets.find((candidate) => candidate.address === address);
  if (wallet === undefined) {
    throw new Error("This account's wallet isn't here.");
  }
  const { signedTransaction } = await sign({ transaction: toBytes(transaction), wallet });
  return toBase64(signedTransaction);
}

const toBytes = (base64: string) => Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
