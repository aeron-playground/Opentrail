import { describe, expect, test } from "bun:test";
import { SOL, USDC } from "@repo/solana";
import { loadFixture } from "../testing";
import { type Asset, classify, type Movement, type Worth } from "./classify";
import { type NormalizedTx, normalizeRpcTransaction } from "./normalize-rpc";

const fixture = async (name: string) => normalizeRpcTransaction(await loadFixture(name));

const usdc = (amountRaw: bigint): Asset => ({ mint: USDC.mint, decimals: 6, amountRaw });
const sol = (amountRaw: bigint): Asset => ({ mint: SOL.mint, decimals: 9, amountRaw });
const token = (mint: string, decimals: number, amountRaw: bigint): Asset => ({
  mint,
  decimals,
  amountRaw,
});

const buy = (bought: Asset, quote: Asset): Movement => ({
  type: "trade",
  side: "buy",
  token: bought,
  quote,
});
const sell = (sold: Asset, quote: Asset): Movement => ({
  type: "trade",
  side: "sell",
  token: sold,
  quote,
});
function transfer(
  direction: "in" | "out",
  kind: Extract<Movement, { type: "transfer" }>["kind"],
  asset: Asset,
  counterparty: string | null = null,
): Movement {
  return { type: "transfer", direction, kind, asset, counterparty };
}
const networkFee = (lamports: bigint) => transfer("out", "network_fee", sol(lamports));

// The numbers come from the steps of each transaction as Solana parses them, not from our code.
describe("classify on real transactions", () => {
  const MEW = "MEW1gQWJ3nEXg2qgERiKu7FAFj79PHvQVREQUzScPP5";
  const CBBTC = "cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij";
  const BOUGHT = "H1qCdzitM2CcFmXpWavTE3GGZmpUeMY5dPQruqPppump";
  const SOLD = "DjHS6tKmBcKL1BzrrFX4jTH1ffp9tsrnsfv1UbN2pump";
  const SWAPPED = "A81xn4rTav8SaYRW9M7NrV446XAh7RowGq7m6ox7pump";
  const SWAPPED_FOR = "SPCXxcqXj6e5dJDVNovHN8744zkbhM2bYudU45BimGb";

  const cases: { name: string; wallet: string; expected: Movement[] }[] = [
    {
      name: "buy-with-usdc",
      wallet: "5g1mPDQMYUc7ic4DwaSGHkvgdykbFZsjiswR8eKfdn8E",
      expected: [networkFee(10_146n), buy(token(MEW, 5, 996_506_341n), usdc(2_768_845n))],
    },
    {
      // A tip of 27,663 lamports went along with the sale.
      name: "sell-for-usdc",
      wallet: "m7VmSjdSN6isudY6PVRa7GuZbG8rPBpB2X2DGHR5awz",
      expected: [
        networkFee(5_230n),
        transfer("out", "other", sol(27_663n)),
        sell(token(CBBTC, 8, 400_000n), usdc(198_400_363n)),
      ],
    },
    {
      // $0.25 of the $50 went to the app that built it: part of what the tokens cost.
      name: "buy-opens-account",
      wallet: "5Hk1De5WY2Z1nCAbN2BfGELwTkE7uDbSUhTRzSjMBuh1",
      expected: [
        networkFee(341_819n),
        transfer("out", "rent", sol(767_350n)),
        transfer("out", "other", sol(32_605n)),
        buy(token(BOUGHT, 6, 368_277_688_914n), usdc(50_000_000n)),
      ],
    },
    {
      // Sold for SOL, so it's a sale of the token and a buy of SOL.
      name: "sell-closes-account",
      wallet: "B216GXiZe27RX7MXsXmHEjAHmV3wzmwRogCbQgvyMYKN",
      expected: [
        networkFee(31_947n),
        transfer("in", "rent", sol(2_039_280n)),
        sell(token(SOLD, 6, 39_958_416_542_326n), sol(11_652_882n)),
        buy(sol(11_652_882n), token(SOLD, 6, 39_958_416_542_326n)),
      ],
    },
    {
      name: "swap-token-for-token",
      wallet: "haqq6qnVBCZt97amh9VUFZRFCkD6NJxoYifacCuqqqq",
      expected: [
        networkFee(124_959n),
        transfer("out", "other", sol(200_000n)),
        sell(token(SWAPPED, 6, 5_035_710_828_357n), token(SWAPPED_FOR, 6, 134_028n)),
        buy(token(SWAPPED_FOR, 6, 134_028n), token(SWAPPED, 6, 5_035_710_828_357n)),
      ],
    },
    {
      name: "external-swap-usdc",
      wallet: "ExYDCa8Gvw8VynhG9SWNKK9k5gg4FpYtf1cF3BUhiDgo",
      expected: [networkFee(5_001n), sell(sol(5_215_620_772n), usdc(628_141_910n))],
    },
    {
      name: "failed",
      wallet: "CA59n4oZNMEdzRPJWjjVEN5SL2kvhkasRMP73SNYh6x4",
      expected: [networkFee(7_327n)],
    },
    {
      name: "version-1",
      wallet: "AXmnRBrNtYYyyo82cLBBhnWJ7o1iqNLZbuEVpDB3V666",
      expected: [networkFee(5_881n)],
    },
  ];
  for (const { name, wallet, expected } of cases) {
    test(name, async () => {
      expect(classify(await fixture(name), wallet)).toEqual(expected);
    });
  }

  test("transfer-sol: a deposit for one side, a withdrawal and the fee for the other", async () => {
    const tx = await fixture("transfer-sol");
    const sender = "AxiomRXZAq1Jgjj9pHmNqVP7Lhu67wLXZJZbaK87TTSk";
    const receiver = "CaSoKH6ivzKpV5rZ2WHrhwAesDiVktA9FNADSNrpFJj2";
    const amount = sol(9_402_371n);
    expect(classify(tx, receiver)).toEqual([transfer("in", "deposit", amount, sender)]);
    expect(classify(tx, sender)).toEqual([
      networkFee(55_000n),
      transfer("out", "withdrawal", amount, receiver),
    ]);
  });

  test("transfer-usdc: a relayer paid the fee, so neither side did", async () => {
    const tx = await fixture("transfer-usdc");
    const sender = "2yhXwyfiELyF336sY6JTWcPxGb3MFuFsQmZbXA6W2upZ";
    const receiver = "7uTT8Xi5RWXzy7h9XL244GRgEycDYDhLjr3ZyNdXi8pZ";
    const relayer = "AgmLJBMDCqWynYnQiPCuj9ewsNNsBJXyzoUhD9LJzN51";
    const amount = usdc(50_000_000n);
    expect(classify(tx, receiver)).toEqual([transfer("in", "deposit", amount, sender)]);
    expect(classify(tx, sender)).toEqual([transfer("out", "withdrawal", amount, receiver)]);
    expect(classify(tx, relayer)).toEqual([networkFee(69_686n)]);
  });

  test("deposit-pays-rent: the sender opened the account, so the receiver got only USDC", async () => {
    const tx = await fixture("deposit-pays-rent");
    const sender = "4KdsvcEJ2JakGhbZtMFyFZdWbt9unisT5LeCm8FmSJY3";
    const receiver = "GPAUtR7Wb8kxsiwrLPfcEdaLfJgFpDJWWhV3mPiqov5r";
    const amount = usdc(25_663_818n);
    expect(classify(tx, receiver)).toEqual([transfer("in", "deposit", amount, sender)]);
    expect(classify(tx, sender)).toEqual([
      networkFee(9_154n),
      transfer("out", "rent", sol(754_475n)),
      transfer("out", "withdrawal", amount, receiver),
    ]);
  });

  test("finds nothing for a wallet that isn't in the transaction", async () => {
    expect(classify(await fixture("transfer-usdc"), "made-up-stranger")).toEqual([]);
  });
});

const ME = "made-up-me";
const OTHER = "made-up-other";
const RENT = 754_475n;

type Delta = [owner: string, delta: bigint];

// A made-up transaction. Tokens are [owner, mint, delta]; SOL and rent are [owner, lamports].
function madeUp(parts: {
  payer?: string;
  fee?: bigint;
  failed?: boolean;
  tokens?: [owner: string, mint: string, delta: bigint][];
  sol?: Delta[];
  rent?: Delta[];
}): NormalizedTx {
  const lamports = (deltas: Delta[] = []) =>
    deltas.map(([owner, deltaLamports]) => ({ owner, deltaLamports, exact: true }));
  return {
    signature: "made-up",
    slot: 1n,
    indexInBlock: 0,
    blockTime: new Date(0),
    failed: parts.failed ?? false,
    feePayer: parts.payer ?? OTHER,
    networkFeeLamports: parts.fee ?? 5_000n,
    tokenDeltas: (parts.tokens ?? []).map(([owner, mint, deltaRaw]) => ({
      owner,
      mint,
      decimals: mint === SOL.mint ? 9 : 6,
      deltaRaw,
    })),
    solDeltas: lamports(parts.sol),
    rentDeltas: lamports(parts.rent),
  };
}

describe("classify on made-up cases", () => {
  const A = "made-up-a";
  const B = "made-up-b";
  const C = "made-up-c";
  const a = (amount: bigint) => token(A, 6, amount);
  const b = (amount: bigint) => token(B, 6, amount);

  const cases: { name: string; tx: NormalizedTx; expected: Movement[] }[] = [
    {
      name: "native and wrapped SOL add up to one deposit, naming its one sender",
      tx: madeUp({
        tokens: [[ME, SOL.mint, 300n]],
        sol: [
          [ME, 700n],
          [OTHER, -6_000n],
        ],
      }),
      expected: [transfer("in", "deposit", sol(1_000n), OTHER)],
    },
    {
      name: "the sender is named, not the relayer that only paid the network fee",
      tx: madeUp({
        sol: [
          [ME, 70n],
          ["made-up-third", -70n],
          [OTHER, -5_000n],
        ],
      }),
      expected: [transfer("in", "deposit", sol(70n), "made-up-third")],
    },
    {
      name: "SOL that comes in while some gets unwrapped: we aren't our own sender",
      tx: madeUp({
        tokens: [[ME, SOL.mint, -300n]],
        sol: [
          [ME, 700n],
          [OTHER, -5_400n],
        ],
      }),
      expected: [transfer("in", "deposit", sol(400n), OTHER)],
    },
    {
      name: "no sender is named when several accounts sent the same token",
      tx: madeUp({
        tokens: [
          [ME, A, 2n],
          [OTHER, A, -1n],
          ["made-up-third", A, -1n],
        ],
      }),
      expected: [transfer("in", "deposit", a(2n))],
    },
    {
      name: "an exchange that sends SOL and pays the rent of the new account: two deposits, no rent",
      tx: madeUp({
        tokens: [
          [ME, A, 9n],
          [OTHER, A, -9n],
        ],
        sol: [
          [ME, 50n],
          [OTHER, -RENT - 5_050n],
        ],
        rent: [[ME, RENT]],
      }),
      expected: [
        transfer("in", "deposit", a(9n), OTHER),
        transfer("in", "deposit", sol(50n), OTHER),
      ],
    },
    {
      name: "claiming tokens into a new account: the rent isn't a price paid for them",
      tx: madeUp({
        payer: ME,
        tokens: [
          [ME, A, 9n],
          [OTHER, A, -9n],
        ],
        sol: [[ME, -RENT - 5_000n]],
        rent: [[ME, RENT]],
      }),
      expected: [
        networkFee(5_000n),
        transfer("out", "rent", sol(RENT)),
        transfer("in", "deposit", a(9n), OTHER),
      ],
    },
    {
      name: "a token bought with SOL: the rent isn't part of the price",
      tx: madeUp({
        payer: ME,
        tokens: [[ME, A, 9n]],
        sol: [[ME, -1_000n - RENT - 5_000n]],
        rent: [[ME, RENT]],
      }),
      expected: [
        networkFee(5_000n),
        transfer("out", "rent", sol(RENT)),
        sell(sol(1_000n), a(9n)),
        buy(a(9n), sol(1_000n)),
      ],
    },
    {
      name: "moving SOL into an own wrapped account changes nothing but the fee and the rent",
      tx: madeUp({
        payer: ME,
        tokens: [[ME, SOL.mint, 1_000n]],
        sol: [[ME, -1_000n - RENT - 5_000n]],
        rent: [[ME, RENT]],
      }),
      expected: [networkFee(5_000n), transfer("out", "rent", sol(RENT))],
    },
    {
      name: "an own account closed and another opened: the rent only moved",
      tx: madeUp({
        payer: ME,
        tokens: [[ME, USDC.mint, 7n]],
        sol: [[ME, -5_000n]],
        rent: [
          [ME, -RENT],
          [OTHER, RENT],
        ],
      }),
      expected: [networkFee(5_000n), transfer("in", "deposit", usdc(7n))],
    },
    {
      name: "rent of someone else's account isn't ours when we didn't pay the network fee",
      tx: madeUp({
        sol: [
          [ME, -100n],
          [OTHER, 100n],
        ],
        rent: [["made-up-third", RENT]],
      }),
      expected: [transfer("out", "withdrawal", sol(100n), OTHER)],
    },
    {
      name: "rent that someone else got back doesn't make ours smaller",
      tx: madeUp({
        payer: ME,
        sol: [[ME, -RENT - 5_000n]],
        rent: [
          [ME, RENT],
          [OTHER, -RENT],
        ],
      }),
      expected: [networkFee(5_000n), transfer("out", "rent", sol(RENT))],
    },
    {
      name: "more rent than SOL that left: only what left is ours",
      tx: madeUp({ sol: [[ME, -100n]], rent: [[ME, RENT]] }),
      expected: [transfer("out", "rent", sol(100n))],
    },
    {
      name: "less SOL than the rent that was freed: the rest went to someone else",
      tx: madeUp({ sol: [[ME, 100n]], rent: [[ME, -RENT]] }),
      expected: [transfer("in", "rent", sol(100n))],
    },
    {
      name: "two tokens in for one out isn't a trade we can price",
      tx: madeUp({
        tokens: [
          [ME, USDC.mint, -10n],
          [ME, A, 5n],
          [ME, B, 6n],
          [OTHER, USDC.mint, 10n],
        ],
        sol: [[ME, -3n]],
      }),
      expected: [
        transfer("out", "other", usdc(10n)),
        transfer("in", "other", a(5n)),
        transfer("in", "other", b(6n)),
        transfer("out", "other", sol(3n)),
      ],
    },
    {
      name: "two tokens in for SOL, neither",
      tx: madeUp({
        tokens: [
          [ME, A, 5n],
          [ME, B, 6n],
        ],
        sol: [[ME, -3n]],
      }),
      expected: [
        transfer("in", "other", a(5n)),
        transfer("in", "other", b(6n)),
        transfer("out", "other", sol(3n)),
      ],
    },
    {
      name: "SOL that comes in next to a swap isn't part of it",
      tx: madeUp({
        tokens: [
          [ME, A, -5n],
          [ME, B, 6n],
        ],
        sol: [[ME, 3n]],
      }),
      expected: [transfer("in", "other", sol(3n)), sell(a(5n), b(6n)), buy(b(6n), a(5n))],
    },
    {
      name: "several tokens sent away are several withdrawals",
      tx: madeUp({
        tokens: [
          [ME, A, -5n],
          [ME, C, -6n],
          [OTHER, A, 5n],
        ],
      }),
      expected: [
        transfer("out", "withdrawal", a(5n), OTHER),
        transfer("out", "withdrawal", token(C, 6, 6n)),
      ],
    },
    {
      name: "a failed transaction costs its payer the fee, and nobody else anything",
      tx: madeUp({ payer: ME, failed: true, sol: [[ME, -5_000n]], tokens: [[ME, A, 5n]] }),
      expected: [networkFee(5_000n)],
    },
    {
      name: "someone else's failed transaction is nothing",
      tx: madeUp({ failed: true, tokens: [[ME, A, 5n]] }),
      expected: [],
    },
    {
      name: "no fee, no row for it",
      tx: madeUp({ payer: ME, fee: 0n, tokens: [[ME, A, 5n]] }),
      expected: [transfer("in", "deposit", a(5n))],
    },
  ];
  for (const { name, tx, expected } of cases) {
    test(name, () => {
      expect(classify(tx, ME)).toEqual(expected);
    });
  }

  test("refuses an own balance too large to read exactly", () => {
    const tx = madeUp({});
    const inexact = [{ owner: ME, deltaLamports: 1n, exact: false }];
    expect(() => classify({ ...tx, solDeltas: inexact }, ME)).toThrow("too large");
    expect(() => classify({ ...tx, rentDeltas: inexact }, ME)).toThrow("too large");
  });

  test("someone else's balance that is too large to read exactly doesn't matter", () => {
    const tx = madeUp({ payer: ME, fee: 0n, sol: [[ME, -9n]] });
    const inexact = [{ owner: OTHER, deltaLamports: 1n, exact: false }];
    expect(classify({ ...tx, rentDeltas: inexact }, ME)).toEqual([
      transfer("out", "withdrawal", sol(9n)),
    ]);
  });
});

// SOL at $190 and a token A at $0.50, as decimals of 9 and 6 would have it; B has no known price.
const worth: Worth = ({ mint, amountRaw }) => {
  if (mint === USDC.mint) return amountRaw;
  if (mint === SOL.mint) return (amountRaw * 190n) / 1_000n;
  return mint === "made-up-a" ? amountRaw / 2n : null;
};

describe("classify when we know what the amounts were worth", () => {
  const dollars = (amount: number) => usdc(BigInt(Math.round(amount * 1_000_000)));
  const a = (amount: number) => token("made-up-a", 6, BigInt(amount * 1_000_000));
  const b = (amount: number) => token("made-up-b", 6, BigInt(amount * 1_000_000));
  const lamports = (amount: number) => sol(BigInt(Math.round(amount * 1_000_000_000)));

  // What moved for us, without a network fee: `out` left, `in` arrived.
  function moved(out: Asset[], into: Asset[]): NormalizedTx {
    const deltas = [...out.map((asset) => ({ ...asset, amountRaw: -asset.amountRaw })), ...into];
    return madeUp({
      tokens: deltas
        .filter(({ mint }) => mint !== SOL.mint)
        .map(({ mint, amountRaw }) => [ME, mint, amountRaw]),
      sol: deltas.filter(({ mint }) => mint === SOL.mint).map(({ amountRaw }) => [ME, amountRaw]),
    });
  }

  const cases: { name: string; tx: NormalizedTx; expected: Movement[] }[] = [
    {
      name: "$1,000 taken back from another app with a tip of 2 cents is a deposit",
      tx: moved([lamports(0.0001)], [dollars(1_000)]),
      expected: [
        transfer("in", "deposit", dollars(1_000)),
        transfer("out", "other", lamports(0.0001)),
      ],
    },
    {
      name: "a token taken back with a tip is a deposit, not a very cheap buy",
      tx: moved([lamports(0.0001)], [a(1_000)]),
      expected: [transfer("in", "deposit", a(1_000)), transfer("out", "other", lamports(0.0001))],
    },
    {
      name: "a token sent away with a small refund of SOL is a withdrawal",
      tx: moved([a(1_000)], [lamports(0.0015)]),
      expected: [
        transfer("out", "withdrawal", a(1_000)),
        transfer("in", "other", lamports(0.0015)),
      ],
    },
    {
      name: "bought with SOL, and a fee of 50 cents in USDC: SOL is the price",
      tx: moved([dollars(0.5), lamports(10)], [a(3_800)]),
      expected: [
        transfer("out", "other", dollars(0.5)),
        sell(lamports(10), a(3_800)),
        buy(a(3_800), lamports(10)),
      ],
    },
    {
      name: "the same for a token without a known price",
      tx: moved([dollars(0.5), lamports(10)], [b(7)]),
      expected: [
        transfer("out", "other", dollars(0.5)),
        sell(lamports(10), b(7)),
        buy(b(7), lamports(10)),
      ],
    },
    {
      name: "sold for SOL, and 50 cents back in USDC: SOL is what it brought in",
      tx: moved([a(3_800)], [dollars(0.5), lamports(10)]),
      expected: [
        transfer("in", "other", dollars(0.5)),
        sell(a(3_800), lamports(10)),
        buy(lamports(10), a(3_800)),
      ],
    },
    {
      name: "bought with USDC and a tip in SOL: USDC is the price",
      tx: moved([dollars(5), lamports(0.001)], [a(10)]),
      expected: [transfer("out", "other", lamports(0.001)), buy(a(10), dollars(5))],
    },
    {
      name: "a token without a known price sold with a tip: the tip isn't what was sold",
      tx: moved([b(7), lamports(0.001)], [dollars(5)]),
      expected: [transfer("out", "other", lamports(0.001)), sell(b(7), dollars(5))],
    },
    {
      name: "two tokens for one can't be priced",
      tx: moved([a(10), b(7)], [dollars(5)]),
      expected: [
        transfer("out", "other", a(10)),
        transfer("out", "other", b(7)),
        transfer("in", "other", dollars(5)),
      ],
    },
    {
      name: "a bad trade that lost most of its value is still a trade",
      tx: moved([dollars(100)], [a(20)]),
      expected: [buy(a(20), dollars(100))],
    },
    {
      name: "a trade far above the price is still a trade",
      tx: moved([a(20)], [dollars(100)]),
      expected: [sell(a(20), dollars(100))],
    },
    {
      name: "more than ten times apart isn't",
      tx: moved([dollars(100.01)], [a(20)]),
      expected: [transfer("out", "withdrawal", dollars(100.01)), transfer("in", "other", a(20))],
    },
    {
      name: "a token without a known price is never doubted",
      tx: moved([lamports(0.0001)], [b(1_000_000)]),
      expected: [sell(lamports(0.0001), b(1_000_000)), buy(b(1_000_000), lamports(0.0001))],
    },
    {
      name: "several tokens on one side stay plain transfers, whatever they're worth",
      tx: moved([dollars(10)], [a(10), b(5)]),
      expected: [
        transfer("out", "other", dollars(10)),
        transfer("in", "other", a(10)),
        transfer("in", "other", b(5)),
      ],
    },
  ];
  for (const { name, tx, expected } of cases) {
    test(name, () => {
      const movements = classify(tx, ME, worth);
      expect(movements).toHaveLength(expected.length);
      expect(movements).toEqual(expect.arrayContaining(expected));
      expect(ledgerChanges(movements)).toEqual(balanceChanges(tx, ME));
    });
  }

  test("names who sent a deposit that came with a tip", () => {
    const tx = madeUp({
      tokens: [
        [ME, USDC.mint, 1_000_000_000n],
        [OTHER, USDC.mint, -1_000_000_000n],
      ],
      sol: [
        [ME, -100_000n],
        ["made-up-tips", 100_000n],
      ],
    });
    expect(classify(tx, ME, worth)).toEqual([
      transfer("in", "deposit", dollars(1_000), OTHER),
      transfer("out", "other", lamports(0.0001)),
    ]);
  });
});

// Per mint, what the balances say changed: SOL counts native and wrapped together.
function balanceChanges(tx: NormalizedTx, wallet: string): Map<string, bigint> {
  const changes = new Map<string, bigint>();
  const add = (mint: string, delta: bigint) => changes.set(mint, (changes.get(mint) ?? 0n) + delta);
  for (const delta of tx.tokenDeltas) if (delta.owner === wallet) add(delta.mint, delta.deltaRaw);
  for (const delta of tx.solDeltas) if (delta.owner === wallet) add(SOL.mint, delta.deltaLamports);
  return new Map([...changes].filter(([, delta]) => delta !== 0n));
}

// The same, added up from the rows. A swap without USDC names each token twice, once as `quote`.
function ledgerChanges(movements: Movement[]): Map<string, bigint> {
  const changes = new Map<string, bigint>();
  const add = ({ mint, amountRaw }: Asset, sign: bigint) =>
    changes.set(mint, (changes.get(mint) ?? 0n) + sign * amountRaw);
  for (const movement of movements) {
    if (movement.type === "transfer") {
      add(movement.asset, movement.direction === "in" ? 1n : -1n);
    } else {
      const sign = movement.side === "buy" ? 1n : -1n;
      add(movement.token, sign);
      if (movement.quote.mint === USDC.mint) add(movement.quote, -sign);
    }
  }
  return new Map([...changes].filter(([, delta]) => delta !== 0n));
}

describe("nothing gets lost: the rows add up to what the balances say", () => {
  test.each([
    "buy-opens-account",
    "buy-with-usdc",
    "deposit-pays-rent",
    "external-swap-usdc",
    "failed",
    "sell-closes-account",
    "sell-for-usdc",
    "swap-token-for-token",
    "transfer-sol",
    "transfer-usdc",
    "version-1",
  ])("for everyone in %s", async (name) => {
    const tx = await fixture(name);
    const owners = new Set([...tx.tokenDeltas, ...tx.solDeltas].map((delta) => delta.owner));
    expect(owners.size).toBeGreaterThan(0);
    for (const owner of owners) {
      expect(ledgerChanges(classify(tx, owner))).toEqual(balanceChanges(tx, owner));
    }
  });

  test("for 2,000 made-up transactions", () => {
    let state = 7;
    const next = (below: number) => {
      state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
      return state % below;
    };
    const amount = () => BigInt(next(7) - 3);
    // Very different prices, so that every way of reading a swap comes up.
    const steep: Worth = ({ mint, amountRaw }) =>
      mint === "made-up-b" ? null : amountRaw * (mint === SOL.mint ? 30n : 1n);
    for (let round = 0; round < 2_000; round++) {
      const tx = madeUp({
        payer: next(2) === 0 ? ME : OTHER,
        fee: BigInt(next(3)),
        tokens: [
          [ME, USDC.mint, amount()],
          [ME, SOL.mint, amount()],
          [ME, "made-up-a", amount()],
          [ME, "made-up-b", next(3) === 0 ? amount() : 0n],
        ],
        sol: [[ME, amount()]],
        rent: [
          [ME, amount()],
          [OTHER, amount()],
        ],
      });
      expect(ledgerChanges(classify(tx, ME))).toEqual(balanceChanges(tx, ME));
      expect(ledgerChanges(classify(tx, ME, steep))).toEqual(balanceChanges(tx, ME));
    }
  });
});
