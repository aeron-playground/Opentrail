import { describe, expect, test } from "bun:test";
import {
  applyBuy,
  applyEvent,
  applySell,
  applyTransferIn,
  applyTransferOut,
  type ChainOrder,
  compareChainOrder,
  EMPTY_POSITION,
  InsufficientQuantityError,
  type LedgerEvent,
  marketValue,
  type Position,
  replay,
  unrealized,
  walk,
} from "./engine";

// Events without a place on the chain, applied in the order written.
type Step = LedgerEvent extends infer E
  ? E extends ChainOrder
    ? Omit<E, keyof ChainOrder>
    : never
  : never;

function run(steps: Step[]): Position {
  return steps.reduce(
    (position, step, index) =>
      applyEvent(position, { ...step, slot: index, signature: `s${index}` }),
    EMPTY_POSITION,
  );
}

// Amounts: tokens with 6 decimals (1 token = 1_000_000n units) and micro-USDC ($1 = 1_000_000n).
describe("average cost", () => {
  const cases: { name: string; steps: Step[]; expected: Position }[] = [
    {
      name: "the worked example on the docs page",
      steps: [
        { kind: "buy", quantity: 10_000_000n, cost: 5_000_000n },
        { kind: "buy", quantity: 10_000_000n, cost: 7_000_000n },
        { kind: "sell", quantity: 5_000_000n, proceeds: 4_000_000n },
      ],
      expected: { quantity: 15_000_000n, costBasis: 9_000_000n, realized: 1_000_000n },
    },
    {
      name: "selling everything leaves no cost and realizes the whole difference",
      steps: [
        { kind: "buy", quantity: 3n, cost: 1_000n },
        { kind: "sell", quantity: 3n, proceeds: 700n },
      ],
      expected: { quantity: 0n, costBasis: 0n, realized: -300n },
    },
    {
      name: "a partial sale at a loss",
      steps: [
        { kind: "buy", quantity: 100n, cost: 1_000n },
        { kind: "sell", quantity: 40n, proceeds: 300n },
      ],
      expected: { quantity: 60n, costBasis: 600n, realized: -100n },
    },
    {
      name: "rounding never loses money: the realized total equals proceeds minus cost",
      steps: [
        { kind: "buy", quantity: 3n, cost: 10n },
        { kind: "sell", quantity: 1n, proceeds: 4n },
        { kind: "sell", quantity: 1n, proceeds: 4n },
        { kind: "sell", quantity: 1n, proceeds: 4n },
      ],
      expected: { quantity: 0n, costBasis: 0n, realized: 2n },
    },
    {
      name: "tokens that arrive are neither a gain nor a loss",
      steps: [
        { kind: "transfer_in", quantity: 50n, value: 500n },
        { kind: "sell", quantity: 50n, proceeds: 500n },
      ],
      expected: { quantity: 0n, costBasis: 0n, realized: 0n },
    },
    {
      name: "tokens that leave take their share of the cost and realize nothing",
      steps: [
        { kind: "buy", quantity: 100n, cost: 1_000n },
        { kind: "transfer_out", quantity: 25n },
        { kind: "sell", quantity: 75n, proceeds: 900n },
      ],
      expected: { quantity: 0n, costBasis: 0n, realized: 150n },
    },
    {
      name: "tokens that cost nothing, like an airdrop bought at zero",
      steps: [{ kind: "buy", quantity: 10n, cost: 0n }],
      expected: { quantity: 10n, costBasis: 0n, realized: 0n },
    },
  ];

  for (const { name, steps, expected } of cases) {
    test(name, () => {
      expect(run(steps)).toEqual(expected);
    });
  }

  test("every step returns a new position and leaves the old one alone", () => {
    const bought = applyBuy(EMPTY_POSITION, { quantity: 10n, cost: 100n });
    const before = { ...bought };
    applySell(bought, { quantity: 5n, proceeds: 60n });
    applyTransferIn(bought, { quantity: 5n, value: 50n });
    applyTransferOut(bought, { quantity: 5n });
    expect(bought).toEqual(before);
    expect(EMPTY_POSITION).toEqual({ quantity: 0n, costBasis: 0n, realized: 0n });
  });
});

describe("refusals", () => {
  const held = applyBuy(EMPTY_POSITION, { quantity: 10n, cost: 100n });

  test.each([
    [
      "selling from an empty position",
      () => applySell(EMPTY_POSITION, { quantity: 1n, proceeds: 1n }),
    ],
    ["selling more than is held", () => applySell(held, { quantity: 11n, proceeds: 1n })],
    ["sending more than is held", () => applyTransferOut(held, { quantity: 11n })],
  ])("%s is an InsufficientQuantityError", (_, act) => {
    expect(act).toThrow(InsufficientQuantityError);
    expect(act).toThrow(RangeError);
  });

  test.each([
    ["a buy of zero", () => applyBuy(held, { quantity: 0n, cost: 1n })],
    ["a negative cost", () => applyBuy(held, { quantity: 1n, cost: -1n })],
    ["a sale of zero", () => applySell(held, { quantity: 0n, proceeds: 1n })],
    ["negative proceeds", () => applySell(held, { quantity: 1n, proceeds: -1n })],
    ["an arrival of zero", () => applyTransferIn(held, { quantity: 0n, value: 1n })],
    ["a negative value", () => applyTransferIn(held, { quantity: 1n, value: -1n })],
    ["a departure of zero", () => applyTransferOut(held, { quantity: 0n })],
    ["a negative market quantity", () => marketValue(-1n, 6, "1")],
    ["a price that isn't a decimal", () => marketValue(1n, 6, "1e3")],
    ["negative decimals", () => marketValue(1n, -1, "1")],
  ])("refuses %s", (_, act) => {
    expect(act).toThrow(RangeError);
  });

  test("the error names itself", () => {
    expect(() => applyTransferOut(EMPTY_POSITION, { quantity: 1n })).toThrow(
      expect.objectContaining({ name: "InsufficientQuantityError" }),
    );
  });
});

describe("marketValue", () => {
  test.each([
    ["1.5 of a 6-decimal token at $1", 1_500_000n, 6, "1", 1_500_000n],
    ["2.5 SOL (9 decimals) at $142.35", 2_500_000_000n, 9, "142.35", 355_875_000n],
    ["1,000,000 BONK (5 decimals) at $0.0000123", 100_000_000_000n, 5, "0.0000123", 12_300_000n],
    ["a dust amount that rounds to zero", 1n, 9, "0.5", 0n],
    ["an exact half of a micro-USDC rounds up", 1n, 6, "0.5", 1n],
    ["nothing held", 0n, 6, "123.45", 0n],
  ])("%s", (_, quantity, decimals, price, expected) => {
    expect(marketValue(quantity, decimals, price)).toBe(expected);
  });
});

describe("unrealized", () => {
  test("the worked example: 15 tokens bought for $9.00 are worth $10.50 at $0.70", () => {
    const position = { quantity: 15_000_000n, costBasis: 9_000_000n, realized: 1_000_000n };
    expect(unrealized(position, 6, "0.70")).toBe(1_500_000n);
  });

  test("below the average cost it's a loss", () => {
    const position = applyBuy(EMPTY_POSITION, { quantity: 1_000_000n, cost: 2_000_000n });
    expect(unrealized(position, 6, "1.5")).toBe(-500_000n);
  });
});

describe("compareChainOrder", () => {
  const buy = { kind: "buy", quantity: 1n, cost: 1n } as const;
  const arrival = { kind: "transfer_in", quantity: 1n, value: 1n } as const;
  const sell = { kind: "sell", quantity: 1n, proceeds: 1n } as const;
  const departure = { kind: "transfer_out", quantity: 1n } as const;

  test.each<[string, LedgerEvent, LedgerEvent, number]>([
    [
      "an earlier slot first",
      { ...sell, slot: 1, signature: "b" },
      { ...buy, slot: 2, signature: "a" },
      -1,
    ],
    [
      "in one slot, the place in the block, even when it puts a sale first",
      { ...sell, slot: 1, indexInBlock: 3, signature: "b" },
      { ...buy, slot: 1, indexInBlock: 9, signature: "a" },
      -1,
    ],
    [
      "without places, what comes in before what goes out",
      { ...buy, slot: 1, signature: "b" },
      { ...sell, slot: 1, signature: "a" },
      -1,
    ],
    [
      "in one transaction, what comes in before what goes out",
      { ...arrival, slot: 1, indexInBlock: 4, signature: "a" },
      { ...departure, slot: 1, indexInBlock: 4, signature: "a" },
      -1,
    ],
    [
      "coming in without a place counts before every known place",
      { ...arrival, slot: 1, signature: "b" },
      { ...sell, slot: 1, indexInBlock: 0, signature: "a" },
      -1,
    ],
    [
      "going out without a place counts after every known place",
      { ...departure, slot: 1, signature: "a" },
      { ...buy, slot: 1, indexInBlock: 900, signature: "b" },
      1,
    ],
    [
      "then the signature",
      { ...buy, slot: 1, signature: "a" },
      { ...buy, slot: 1, signature: "b" },
      -1,
    ],
    [
      "then a sale before a transfer in the same transaction",
      { ...sell, slot: 1, signature: "a" },
      { ...departure, slot: 1, signature: "a" },
      -1,
    ],
    [
      "then the smaller amount",
      { ...departure, slot: 1, signature: "a", quantity: 2n },
      { ...departure, slot: 1, signature: "a", quantity: 9n },
      -1,
    ],
    ["the same event", { ...buy, slot: 1, signature: "a" }, { ...buy, slot: 1, signature: "a" }, 0],
  ])("%s", (_, a, b, sign) => {
    expect(Math.sign(compareChainOrder(a, b))).toBe(sign);
    expect(Math.sign(compareChainOrder(b, a))).toBe(sign === 0 ? 0 : -sign);
  });
});

// A small, seeded generator, so a failure always shows the same history.
function random(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state % below;
  };
}

function shuffled<T>(items: T[], seed: number): T[] {
  const next = random(seed);
  const copy = [...items];
  for (let index = copy.length - 1; index > 0; index--) {
    const other = next(index + 1);
    [copy[index], copy[other]] = [copy[other] as T, copy[index] as T];
  }
  return copy;
}

describe("replay", () => {
  test("nothing happened: an empty position", () => {
    expect(replay([])).toEqual(EMPTY_POSITION);
  });

  test("a sale that arrives before its buy still counts, once the history is rebuilt", () => {
    const sell: LedgerEvent = {
      kind: "sell",
      quantity: 5n,
      proceeds: 80n,
      slot: 20,
      signature: "b",
    };
    const buy: LedgerEvent = { kind: "buy", quantity: 10n, cost: 100n, slot: 10, signature: "a" };
    expect(() => applyEvent(EMPTY_POSITION, sell)).toThrow(InsufficientQuantityError);
    expect(replay([sell, buy])).toEqual({ quantity: 5n, costBasis: 50n, realized: 30n });
  });

  function history(seed: number): LedgerEvent[] {
    const next = random(seed);
    const events: LedgerEvent[] = [];
    let held = 0n;
    for (let slot = 0; slot < 60; slot++) {
      const order = { slot, indexInBlock: next(3), signature: `sig-${seed}-${slot}` };
      const amount = BigInt(1 + next(1_000));
      const choice = held === 0n ? next(2) * 2 : next(4);
      if (choice === 0) {
        events.push({ kind: "buy", quantity: amount, cost: BigInt(next(5_000)), ...order });
        held += amount;
      } else if (choice === 1) {
        const quantity = 1n + (amount % held);
        events.push({ kind: "sell", quantity, proceeds: BigInt(next(5_000)), ...order });
        held -= quantity;
      } else if (choice === 2) {
        events.push({
          kind: "transfer_in",
          quantity: amount,
          value: BigInt(next(5_000)),
          ...order,
        });
        held += amount;
      } else {
        const quantity = 1n + (amount % held);
        events.push({ kind: "transfer_out", quantity, ...order });
        held -= quantity;
      }
    }
    return events;
  }

  for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
    test(`history ${seed}: rebuilding from scratch equals updating step by step`, () => {
      const events = history(seed);
      const stepByStep = events.reduce(applyEvent, EMPTY_POSITION);
      expect(replay(shuffled(events, seed + 100))).toEqual(stepByStep);
    });
  }
});

describe("walk", () => {
  test("gives the position before and after every event, in chain order", () => {
    const sell = { kind: "sell", quantity: 5n, proceeds: 80n, slot: 20, signature: "b" } as const;
    const buy = { kind: "buy", quantity: 10n, cost: 100n, slot: 10, signature: "a" } as const;
    const bought = { quantity: 10n, costBasis: 100n, realized: 0n };
    const sold = { quantity: 5n, costBasis: 50n, realized: 30n };

    expect(walk([sell, buy])).toEqual({
      steps: [
        { event: buy, before: EMPTY_POSITION, after: bought, missing: 0n },
        { event: sell, before: bought, after: sold, missing: 0n },
      ],
      position: sold,
    });
  });

  test("hands back the very events it was given, so a caller can match them to its rows", () => {
    const event = { kind: "buy", quantity: 1n, cost: 1n, slot: 1, signature: "a", id: 7 } as const;
    expect(walk([event]).steps[0]?.event).toBe(event);
  });

  test("leaves the list it was given alone", () => {
    const events: LedgerEvent[] = [
      { kind: "buy", quantity: 1n, cost: 1n, slot: 2, signature: "b" },
      { kind: "buy", quantity: 1n, cost: 1n, slot: 1, signature: "a" },
    ];
    walk(events);
    expect(events.map((event) => event.signature)).toEqual(["b", "a"]);
  });

  test("nothing happened: no steps and an empty position", () => {
    expect(walk([])).toEqual({ steps: [], position: EMPTY_POSITION });
  });

  // 40 tokens that cost $10, then 100 leave: 60 are missing.
  const held = { kind: "buy", quantity: 40n, cost: 10_000_000n, slot: 1, signature: "a" } as const;

  test("a sale of more than is held counts the missing tokens at the sale price", () => {
    const { steps, position } = walk([
      held,
      { kind: "sell", quantity: 100n, proceeds: 50_000_000n, slot: 2, signature: "b" },
    ]);
    // The 60 missing cost $30, so only the 40 that were known make a profit: $20 - $10.
    expect(steps[1]?.missing).toBe(60n);
    expect(steps[1]?.before).toEqual({ quantity: 40n, costBasis: 10_000_000n, realized: 0n });
    expect(position).toEqual({ quantity: 0n, costBasis: 0n, realized: 10_000_000n });
  });

  test("a sale of something never seen arriving is neither a gain nor a loss", () => {
    const { steps, position } = walk([
      { kind: "sell", quantity: 7n, proceeds: 999n, slot: 2, signature: "b" },
    ]);
    expect(steps[0]?.missing).toBe(7n);
    expect(position).toEqual(EMPTY_POSITION);
  });

  test("more sent away than is held realizes nothing and leaves nothing", () => {
    const { steps, position } = walk([
      held,
      { kind: "transfer_out", quantity: 100n, slot: 2, signature: "b" },
    ]);
    expect(steps[1]?.missing).toBe(60n);
    expect(position).toEqual(EMPTY_POSITION);
  });

  // 100 tokens arrived and we don't know what they were worth.
  const unpriced = { kind: "transfer_in", quantity: 100n, value: null } as const;

  test("tokens that arrived with an unknown value are neither a gain nor a loss when sold", () => {
    const { steps, position } = walk([
      { ...unpriced, slot: 1, signature: "a" },
      { kind: "sell", quantity: 25n, proceeds: 1_000n, slot: 2, signature: "b" },
      { kind: "sell", quantity: 75n, proceeds: 9_000n, slot: 3, signature: "c" },
    ]);
    expect(steps.map((step) => step.after.realized)).toEqual([0n, 0n, 0n]);
    expect(steps.map((step) => step.missing)).toEqual([0n, 0n, 0n]);
    expect(position).toEqual(EMPTY_POSITION);
  });

  test("next to bought tokens, only the bought share of a sale makes a result", () => {
    // Half of the tokens cost $3 and half are unknown, so half of the $5 counts against $1.50.
    const { steps } = walk([
      { kind: "buy", quantity: 100n, cost: 3_000_000n, slot: 1, signature: "a" },
      { ...unpriced, slot: 2, signature: "b" },
      { kind: "sell", quantity: 100n, proceeds: 5_000_000n, slot: 3, signature: "c" },
    ]);
    expect(steps[2]?.after).toEqual({
      quantity: 100n,
      costBasis: 1_500_000n,
      realized: 1_000_000n,
    });
  });

  test("sending tokens away takes the unknown ones along in the same share", () => {
    const { position } = walk([
      { kind: "buy", quantity: 100n, cost: 3_000_000n, slot: 1, signature: "a" },
      { ...unpriced, slot: 2, signature: "b" },
      { kind: "transfer_out", quantity: 100n, slot: 3, signature: "c" },
      { kind: "sell", quantity: 100n, proceeds: 5_000_000n, slot: 4, signature: "d" },
    ]);
    expect(position).toEqual({ quantity: 0n, costBasis: 0n, realized: 1_000_000n });
  });

  test("once all of them are gone, later tokens count as usual", () => {
    const { position } = walk([
      { ...unpriced, slot: 1, signature: "a" },
      { kind: "sell", quantity: 100n, proceeds: 5_000n, slot: 2, signature: "b" },
      { kind: "buy", quantity: 10n, cost: 1_000n, slot: 3, signature: "c" },
      { kind: "sell", quantity: 10n, proceeds: 1_700n, slot: 4, signature: "d" },
    ]);
    expect(position.realized).toBe(700n);
  });

  test("tokens known to be worth nothing are a full gain when sold", () => {
    const { position } = walk([
      { ...unpriced, value: 0n, slot: 1, signature: "a" },
      { kind: "sell", quantity: 100n, proceeds: 5_000n, slot: 2, signature: "b" },
    ]);
    expect(position.realized).toBe(5_000n);
  });

  test("a buy and a sale of all of it in one block leave no gap", () => {
    const { steps } = walk([
      { kind: "sell", quantity: 10n, proceeds: 90n, slot: 5, signature: "a" },
      { kind: "buy", quantity: 10n, cost: 80n, slot: 5, signature: "b" },
    ]);
    expect(steps.map((step) => step.missing)).toEqual([0n, 0n]);
  });

  test("any order in, the same result out, also when only some places in a block are known", () => {
    // One block: with a pair-by-pair rule, these three can go round in a circle.
    const events: LedgerEvent[] = [
      { kind: "buy", quantity: 100n, cost: 1_000n, slot: 1, signature: "start" },
      { kind: "sell", quantity: 10n, proceeds: 333n, slot: 5, indexInBlock: 1, signature: "z" },
      { kind: "sell", quantity: 20n, proceeds: 100n, slot: 5, signature: "m" },
      { kind: "buy", quantity: 7n, cost: 991n, slot: 5, indexInBlock: 2, signature: "a" },
      { kind: "transfer_in", quantity: 3n, value: 17n, slot: 5, signature: "k" },
      { kind: "transfer_out", quantity: 9n, slot: 5, indexInBlock: 3, signature: "c" },
      { kind: "transfer_out", quantity: 4n, slot: 5, indexInBlock: 3, signature: "c" },
      { kind: "sell", quantity: 11n, proceeds: 71n, slot: 5, indexInBlock: 3, signature: "c" },
      { kind: "transfer_in", quantity: 21n, value: null, slot: 5, signature: "n" },
      { kind: "transfer_out", quantity: 40n, slot: 6, signature: "d" },
      { kind: "sell", quantity: 50n, proceeds: 777n, slot: 6, signature: "f" },
      { kind: "buy", quantity: 13n, cost: 131n, slot: 7, signature: "e" },
    ];
    const expected = walk(events);
    for (let seed = 1; seed <= 200; seed++) {
      expect(walk(shuffled(events, seed))).toEqual(expected);
    }
  });
});
