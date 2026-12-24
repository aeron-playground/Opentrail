import { expect, test } from "bun:test";
import { signWithWallet } from "./sign-transaction";

type Wallet = { address: string };
const FIRST = { address: "FirstWallet" };
const OWN = { address: "OwnWallet" };

// Adds one byte, so the answer is not what went in.
function fakeSigner() {
  const calls: { transaction: Uint8Array; wallet: Wallet }[] = [];
  return {
    calls,
    sign: async (input: { transaction: Uint8Array; wallet: Wallet }) => {
      calls.push(input);
      return { signedTransaction: new Uint8Array([...input.transaction, 255]) };
    },
  };
}

test("signs with the account's own wallet, not the first one in the list", async () => {
  const { calls, sign } = fakeSigner();
  // "AAH+" is the bytes 0, 1 and 254.
  const signed = await signWithWallet("AAH+", "OwnWallet", { wallets: [FIRST, OWN], sign });
  expect(calls).toEqual([{ transaction: new Uint8Array([0, 1, 254]), wallet: OWN }]);
  expect(signed).toBe("AAH+/w==");
});

test("signs nothing when the account's wallet isn't there", async () => {
  const { calls, sign } = fakeSigner();
  await expect(signWithWallet("AAH+", "OwnWallet", { wallets: [FIRST], sign })).rejects.toThrow(
    "This account's wallet isn't here.",
  );
  expect(calls).toEqual([]);
});
