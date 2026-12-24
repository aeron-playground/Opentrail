// What a transaction means for one of our wallets. Pure: no database, no network. It only looks at
// what changed in the wallet, never at which program did it, so any exchange works.
import type { SwapSide, TransferDirection, TransferKind } from "@repo/db";
import { SOL, USDC } from "@repo/solana";
import type { NormalizedTx, SolDelta } from "./normalize-rpc";

// An amount of one token, always positive. Native and wrapped SOL are both SOL.
export type Asset = { mint: string; decimals: number; amountRaw: bigint };

export type Movement =
  // Without USDC, a swap is two trades that name each other: a sale of one token, a buy of the other.
  | { type: "trade"; side: SwapSide; token: Asset; quote: Asset }
  | {
      type: "transfer";
      direction: TransferDirection;
      kind: TransferKind;
      asset: Asset;
      // The one account on the other side, when the transaction shows exactly one.
      counterparty: string | null;
    };

/** What an amount was worth in micro-USDC at the time, or null when we don't know. */
export type Worth = (asset: Asset) => bigint | null;

type Change = { mint: string; decimals: number; delta: bigint };
type Swap = { sold: Change; bought: Change };

// Even a terrible trade keeps a tenth of its value. A tip or a refund is far smaller than that.
const MAX_VALUE_RATIO = 10n;

/**
 * `worth` tells a price from a tip. Without it, or for a token without a price, one token out and
 * one token in always counts as a trade.
 */
export function classify(tx: NormalizedTx, wallet: string, worth: Worth = () => null): Movement[] {
  const fee = tx.feePayer === wallet ? tx.networkFeeLamports : 0n;
  const paidFee = solMoved(-fee, "network_fee");
  // A failed transaction changes nothing else, but its fee is gone.
  if (tx.failed) {
    return paidFee;
  }
  const solChange = lamportsOf(tx, tx.solDeltas, wallet) + fee;
  const rent = rentPaid(tx, wallet, solChange);
  const changes = changesOf(tx, wallet, solChange + rent);
  return [...paidFee, ...solMoved(-rent, "rent"), ...readChanges(tx, wallet, changes, worth)];
}

// What moved, once fees and rent are out of the way.
function readChanges(
  tx: NormalizedTx,
  wallet: string,
  changes: Change[],
  worth: Worth,
): Movement[] {
  const swap = findSwap(changes, worth);
  if (!swap) {
    const oneWay = new Set(changes.map(({ delta }) => delta > 0n)).size === 1;
    return changes.map((change) => transferOf(tx, wallet, change, oneWay));
  }
  const [sold, bought] = [worth(assetOf(swap.sold)), worth(assetOf(swap.bought))];
  if (farApart(sold, bought)) {
    // Not a price but a tip or a refund, next to money that only came in or only went out.
    const main = (sold ?? 0n) > (bought ?? 0n) ? swap.sold : swap.bought;
    return changes.map((change) => transferOf(tx, wallet, change, change === main));
  }
  const beside = changes.filter((change) => change !== swap.sold && change !== swap.bought);
  return [...beside.map((change) => transferOf(tx, wallet, change, false)), ...tradesOf(swap)];
}

const farApart = (a: bigint | null, b: bigint | null) =>
  a !== null && b !== null && (a > b * MAX_VALUE_RATIO || b > a * MAX_VALUE_RATIO);

// One token out and one in. Next to those, SOL is a tip or a refund, unless it's the bigger part.
function findSwap(changes: Change[], worth: Worth): Swap | null {
  const sol = changes.find((change) => change.mint === SOL.mint);
  const swap = pairOf(changes.filter((change) => change !== sol));
  if (!swap || !sol) {
    return swap ?? pairOf(changes);
  }
  const side = sol.delta < 0n ? "sold" : "bought";
  const [solWorth, otherWorth] = [worth(assetOf(sol)), worth(assetOf(swap[side]))];
  const solIsBigger = solWorth !== null && otherWorth !== null && solWorth > otherWorth;
  return solIsBigger ? { ...swap, [side]: sol } : swap;
}

function pairOf(changes: Change[]): Swap | null {
  const [sold, ...moreSold] = changes.filter(({ delta }) => delta < 0n);
  const [bought, ...moreBought] = changes.filter(({ delta }) => delta > 0n);
  const isPair = sold && bought && moreSold.length === 0 && moreBought.length === 0;
  return isPair ? { sold, bought } : null;
}

function tradesOf(swap: Swap): Movement[] {
  const [sold, bought] = [assetOf(swap.sold), assetOf(swap.bought)];
  const sale: Movement = { type: "trade", side: "sell", token: sold, quote: bought };
  const buy: Movement = { type: "trade", side: "buy", token: bought, quote: sold };
  if (sold.mint === USDC.mint) {
    return [buy];
  }
  return bought.mint === USDC.mint ? [sale] : [sale, buy];
}

// Money that only came in is a deposit, and money that only went out a withdrawal.
function transferOf(tx: NormalizedTx, wallet: string, change: Change, plain: boolean): Movement {
  const direction = change.delta > 0n ? "in" : "out";
  const kind = direction === "in" ? "deposit" : "withdrawal";
  return {
    type: "transfer",
    direction,
    kind: plain ? kind : "other",
    asset: assetOf(change),
    counterparty: plain ? otherSideOf(tx, wallet, change) : null,
  };
}

// The wallet's change per token. Native and wrapped SOL share the wSOL mint, so they become one.
function changesOf(tx: NormalizedTx, wallet: string, solChange: bigint): Change[] {
  const changes = new Map<string, Change>();
  const add = (mint: string, decimals: number, delta: bigint) => {
    const change = changes.get(mint) ?? { mint, decimals, delta: 0n };
    changes.set(mint, { ...change, delta: change.delta + delta });
  };
  for (const delta of tx.tokenDeltas) {
    if (delta.owner === wallet) add(delta.mint, delta.decimals, delta.deltaRaw);
  }
  add(SOL.mint, SOL.decimals, solChange);
  return [...changes.values()].filter(({ delta }) => delta !== 0n);
}

/**
 * The SOL this wallet locked in token accounts, or got back from its own (negative). Never more
 * than the SOL that moved, so an account someone else paid for doesn't count.
 */
function rentPaid(tx: NormalizedTx, wallet: string, solChange: bigint): bigint {
  // Whoever pays the network fee also pays for accounts it opens for others, like a new receiver.
  const forOthers = tx.feePayer === wallet ? rentOfOthers(tx, wallet) : 0n;
  const locked = lamportsOf(tx, tx.rentDeltas, wallet) + forOthers;
  if (solChange < 0n && locked > 0n) {
    return smaller(-solChange, locked);
  }
  if (solChange > 0n && locked < 0n) {
    return -smaller(solChange, -locked);
  }
  return 0n;
}

function rentOfOthers(tx: NormalizedTx, wallet: string): bigint {
  return tx.rentDeltas
    .filter(({ owner, exact, deltaLamports }) => owner !== wallet && exact && deltaLamports > 0n)
    .reduce((sum, { deltaLamports }) => sum + deltaLamports, 0n);
}

function lamportsOf(tx: NormalizedTx, deltas: SolDelta[], owner: string): bigint {
  const found = deltas.find((delta) => delta.owner === owner);
  if (found && !found.exact) {
    throw new Error(`The SOL balance of ${owner} in ${tx.signature} is too large to read exactly`);
  }
  return found?.deltaLamports ?? 0n;
}

// SOL that moved for a known reason: one row, or none when nothing moved.
function solMoved(delta: bigint, kind: TransferKind): Movement[] {
  if (delta === 0n) {
    return [];
  }
  const asset = assetOf({ mint: SOL.mint, decimals: SOL.decimals, delta });
  return [
    { type: "transfer", direction: delta > 0n ? "in" : "out", kind, asset, counterparty: null },
  ];
}

// Who sent it, or who got it: the one account whose balance moved the other way.
function otherSideOf(tx: NormalizedTx, wallet: string, change: Change): string | null {
  const opposite = (delta: bigint) => (change.delta > 0n ? delta < 0n : delta > 0n);
  const found = new Set(
    tx.tokenDeltas
      .filter(({ mint, deltaRaw }) => mint === change.mint && opposite(deltaRaw))
      .map(({ owner }) => owner),
  );
  if (change.mint === SOL.mint) {
    for (const { owner, deltaLamports } of tx.solDeltas) {
      // Paying the network fee isn't sending money.
      const fee = tx.feePayer === owner ? tx.networkFeeLamports : 0n;
      if (opposite(deltaLamports + fee)) found.add(owner);
    }
  }
  found.delete(wallet);
  const [only, ...others] = found;
  return only !== undefined && others.length === 0 ? only : null;
}

const assetOf = ({ mint, decimals, delta }: Change): Asset => ({
  mint,
  decimals,
  amountRaw: delta < 0n ? -delta : delta,
});

const smaller = (a: bigint, b: bigint) => (a < b ? a : b);
