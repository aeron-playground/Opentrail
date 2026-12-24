import { mulDiv, parseDecimal, pow10 } from "./math";

// Average-cost profit and loss (ADR 0010). Quantities are raw token units; money is micro-USDC.

export type Position = {
  /** How many raw token units the ledger says the wallet holds. */
  quantity: bigint;
  /** What the tokens still held cost, fees included. */
  costBasis: bigint;
  /** Profit or loss already taken by selling. */
  realized: bigint;
};

export const EMPTY_POSITION: Position = { quantity: 0n, costBasis: 0n, realized: 0n };

/** Thrown when a sell or an outgoing transfer is larger than the position. */
export class InsufficientQuantityError extends RangeError {
  constructor(message: string) {
    super(message);
    this.name = "InsufficientQuantityError";
  }
}

function requirePositive(value: bigint, what: string) {
  if (value <= 0n) {
    throw new RangeError(`${what} must be greater than zero.`);
  }
}

function requireNotNegative(value: bigint, what: string) {
  if (value < 0n) {
    throw new RangeError(`${what} can't be negative.`);
  }
}

function requireHeld(position: Position, quantity: bigint) {
  if (quantity > position.quantity) {
    throw new InsufficientQuantityError(
      `The position holds ${position.quantity} units, fewer than the ${quantity} requested.`,
    );
  }
}

/** Buying adds the tokens and everything paid for them, fee included. */
export function applyBuy(
  position: Position,
  { quantity, cost }: { quantity: bigint; cost: bigint },
): Position {
  requirePositive(quantity, "The quantity");
  requireNotNegative(cost, "The cost");
  return {
    ...position,
    quantity: position.quantity + quantity,
    costBasis: position.costBasis + cost,
  };
}

/** Selling realizes what it brought in, after the fee, minus the average cost of what was sold. */
export function applySell(
  position: Position,
  { quantity, proceeds }: { quantity: bigint; proceeds: bigint },
): Position {
  requirePositive(quantity, "The quantity");
  requireNotNegative(proceeds, "The proceeds");
  requireHeld(position, quantity);
  const costOfSold = mulDiv(position.costBasis, quantity, position.quantity);
  return {
    quantity: position.quantity - quantity,
    costBasis: position.costBasis - costOfSold,
    realized: position.realized + proceeds - costOfSold,
  };
}

/** Tokens that arrive count at their value on arrival, so arriving is never a gain or a loss. */
export function applyTransferIn(
  position: Position,
  { quantity, value }: { quantity: bigint; value: bigint },
): Position {
  requirePositive(quantity, "The quantity");
  requireNotNegative(value, "The value");
  return {
    ...position,
    quantity: position.quantity + quantity,
    costBasis: position.costBasis + value,
  };
}

/** Tokens that leave take their share of the cost with them, and realize nothing. */
export function applyTransferOut(position: Position, { quantity }: { quantity: bigint }): Position {
  requirePositive(quantity, "The quantity");
  requireHeld(position, quantity);
  const costOut = mulDiv(position.costBasis, quantity, position.quantity);
  return {
    ...position,
    quantity: position.quantity - quantity,
    costBasis: position.costBasis - costOut,
  };
}

/**
 * What a quantity is worth in micro-USDC at a price in dollars per whole token, given as a
 * decimal string ("0.0000123"). Rounded half up to the nearest micro-USDC.
 */
export function marketValue(quantity: bigint, decimals: number, price: string): bigint {
  requireNotNegative(quantity, "The quantity");
  const { digits, scale } = parseDecimal(price);
  return mulDiv(quantity, digits * 1_000_000n, pow10(decimals + scale));
}

/** The profit or loss on the tokens still held, at the given price. Negative is a loss. */
export function unrealized(position: Position, decimals: number, price: string): bigint {
  return marketValue(position.quantity, decimals, price) - position.costBasis;
}

/** Where an event sits on the chain: its slot, its place in the block when known, its signature. */
export type ChainOrder = { slot: number; indexInBlock?: number; signature: string };

export type LedgerEvent = ChainOrder &
  (
    | { kind: "buy"; quantity: bigint; cost: bigint }
    | { kind: "sell"; quantity: bigint; proceeds: bigint }
    | { kind: "transfer_in"; quantity: bigint; value: bigint }
    | { kind: "transfer_out"; quantity: bigint }
  );

// In one transaction: what comes in first, then sales, then what is sent away.
const KIND_ORDER = { buy: 0, transfer_in: 1, sell: 2, transfer_out: 3 } as const;

const comesIn = (event: LedgerEvent) => event.kind === "buy" || event.kind === "transfer_in";

// Without a known place in the block, tokens arrive first and leave last, so no gap appears.
function placeInBlock(event: LedgerEvent): number {
  return event.indexInBlock ?? (comesIn(event) ? -1 : Number.POSITIVE_INFINITY);
}

function compare<T extends number | bigint | string>(a: T, b: T): number {
  if (a === b) {
    return 0;
  }
  return a < b ? -1 : 1;
}

/** Sorts events the way the chain ran them. Every event has a fixed key, so it can't be circular. */
export function compareChainOrder(a: LedgerEvent, b: LedgerEvent): number {
  return (
    compare(a.slot, b.slot) ||
    compare(placeInBlock(a), placeInBlock(b)) ||
    compare(a.signature, b.signature) ||
    compare(KIND_ORDER[a.kind], KIND_ORDER[b.kind]) ||
    compare(a.quantity, b.quantity)
  );
}

export function applyEvent(position: Position, event: LedgerEvent): Position {
  switch (event.kind) {
    case "buy":
      return applyBuy(position, event);
    case "sell":
      return applySell(position, event);
    case "transfer_in":
      return applyTransferIn(position, event);
    case "transfer_out":
      return applyTransferOut(position, event);
  }
}

/** Builds a position from scratch: events are applied in chain order, whatever order they came in. */
export function replay(events: readonly LedgerEvent[]): Position {
  return [...events].sort(compareChainOrder).reduce(applyEvent, EMPTY_POSITION);
}

export type Step<E extends LedgerEvent = LedgerEvent> = {
  event: E;
  before: Position;
  after: Position;
  /** How many tokens left that the ledger never saw arrive. */
  missing: bigint;
};

// Missing tokens count as arrived just before, at the sale price: no false profit, no false loss.
function addMissing(position: Position, event: LedgerEvent, missing: bigint): Position {
  const value = event.kind === "sell" ? mulDiv(event.proceeds, missing, event.quantity) : 0n;
  return applyTransferIn(position, { quantity: missing, value });
}

/**
 * Like replay, but it never refuses a history with gaps, and it shows every step. Use it for real
 * wallets, where a deposit can be unknown or still on its way.
 */
export function walk<E extends LedgerEvent>(
  events: readonly E[],
): { steps: Step<E>[]; position: Position } {
  let position = EMPTY_POSITION;
  const steps = [...events].sort(compareChainOrder).map((event) => {
    const before = position;
    const short = comesIn(event) ? 0n : event.quantity - before.quantity;
    const missing = short > 0n ? short : 0n;
    const covered = missing > 0n ? addMissing(before, event, missing) : before;
    position = applyEvent(covered, event);
    return { event, before, after: position, missing };
  });
  return { steps, position };
}
