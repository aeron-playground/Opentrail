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

type Change = { mint: string; decimals: number; delta: bigint };

export function classify(tx: NormalizedTx, wallet: string): Movement[] {
  const fee = tx.feePayer === wallet ? tx.networkFeeLamports : 0n;
  const paidFee = solMoved(-fee, "network_fee");
  // A failed transaction changes nothing else, but its fee is gone.
  if (tx.failed) {
    return paidFee;
  }
  const solChange = lamportsOf(tx, tx.solDeltas, wallet) + fee;
  const rent = rentPaid(tx, wallet, solChange);
  const changes = changesOf(tx, wallet, solChange + rent);
  return [...paidFee, ...solMoved(-rent, "rent"), ...readChanges(tx, wallet, changes)];
}

// What moved, once fees and rent are out of the way.
function readChanges(tx: NormalizedTx, wallet: string, changes: Change[]): Movement[] {
  const tokens = changes.filter((change) => change.mint !== SOL.mint);
  const swapped = tokens.some(({ delta }) => delta > 0n) && tokens.some(({ delta }) => delta < 0n);
  // SOL next to a swap between two other tokens is a tip or a refund, not part of the price.
  const beside = swapped ? changes.filter((change) => change.mint === SOL.mint) : [];
  const main = swapped ? tokens : changes;
  return [
    ...beside.flatMap(({ delta }) => solMoved(delta, "other")),
    ...(tradesIn(main) ?? transfersIn(tx, wallet, main)),
  ];
}

// One token out and one token in is a trade. Anything else can't be priced.
function tradesIn(changes: Change[]): Movement[] | null {
  const [sold, ...moreSold] = changes.filter(({ delta }) => delta < 0n).map(assetOf);
  const [bought, ...moreBought] = changes.filter(({ delta }) => delta > 0n).map(assetOf);
  if (!sold || !bought || moreSold.length > 0 || moreBought.length > 0) {
    return null;
  }
  const sale: Movement = { type: "trade", side: "sell", token: sold, quote: bought };
  const buy: Movement = { type: "trade", side: "buy", token: bought, quote: sold };
  if (sold.mint === USDC.mint) {
    return [buy];
  }
  return bought.mint === USDC.mint ? [sale] : [sale, buy];
}

function transfersIn(tx: NormalizedTx, wallet: string, changes: Change[]): Movement[] {
  const cameIn = changes.some(({ delta }) => delta > 0n);
  const wentOut = changes.some(({ delta }) => delta < 0n);
  return changes.map((change) => {
    const mixed = cameIn && wentOut;
    const direction = change.delta > 0n ? "in" : "out";
    return {
      type: "transfer",
      direction,
      kind: mixed ? "other" : direction === "in" ? "deposit" : "withdrawal",
      asset: assetOf(change),
      counterparty: mixed ? null : otherSideOf(tx, wallet, change),
    };
  });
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
