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
    // `value` is null when nobody knows what the tokens were worth.
    | { kind: "transfer_in"; quantity: bigint; value: bigint | null }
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
      return applyTransferIn(position, { quantity: event.quantity, value: event.value ?? 0n });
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

// The part of a sale that brought in tokens of unknown cost: neither a gain nor a loss.
function withoutUnpriced(event: LedgerEvent, unpriced: bigint, held: bigint): LedgerEvent {
  if (event.kind !== "sell" || unpriced === 0n) {
    return event;
  }
  return { ...event, proceeds: event.proceeds - mulDiv(event.proceeds, unpriced, held) };
}

/**
 * Like replay, but for real wallets, and it shows every step. It never refuses a history with
 * gaps: tokens that leave without ever arriving, or that arrived with an unknown value, count as
 * bought at the price they are sold for.
 */
export function walk<E extends LedgerEvent>(
  events: readonly E[],
): { steps: Step<E>[]; position: Position } {
  let position = EMPTY_POSITION;
  // How many of the tokens held have an unknown cost. Selling takes its share of them along.
  let unpriced = 0n;
  const steps = [...events].sort(compareChainOrder).map((event) => {
    const before = position;
    if (comesIn(event)) {
      position = applyEvent(before, event);
      unpriced += event.kind === "transfer_in" && event.value === null ? event.quantity : 0n;
      return { event, before, after: position, missing: 0n };
    }
    const short = event.quantity - before.quantity;
    const missing = short > 0n ? short : 0n;
    const held = { ...before, quantity: before.quantity + missing };
    unpriced += missing;
    position = applyEvent(held, withoutUnpriced(event, unpriced, held.quantity));
    unpriced -= mulDiv(unpriced, event.quantity, held.quantity);
    return { event, before, after: position, missing };
  });
  return { steps, position };
}
