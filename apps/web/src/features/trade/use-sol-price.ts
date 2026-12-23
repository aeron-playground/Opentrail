import { SOL } from "@repo/solana";
import { useToken } from "../tokens/use-token";

/** Dollars for one SOL, to tell network costs in dollars. Null until it's known. */
export const useSolPrice = () => useToken(SOL.mint).data?.priceUsd ?? null;
