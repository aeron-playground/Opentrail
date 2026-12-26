import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { SOL, USDC } from "@repo/solana";
import { createSolanaWallets, HISTORY_PAGE } from "./wallets";

// A real mainnet account (public data), as saved in the fixture.
const WALLET = "5g1mPDQMYUc7ic4DwaSGHkvgdykbFZsjiswR8eKfdn8E";
const PUMP = "pumpCmXqMfrsAkQ5r49WcJnRayYRqmXz6ae8H7H9Dfn";
const RPC_URL = "https://rpc.example.test/?api-key=test-key-0123";
const SPL_TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

type Asked = { method: string; params: [string, Record<string, unknown>, unknown?] };
type Answer = object | Response | Error;

const realAnswers = (): Promise<{
  balance: object;
  splToken: object;
  token2022: object;
  history: object;
}> => Bun.file(join(import.meta.dir, "../../../test/fixtures/solana-wallet.json")).json();

// Answers each question by what was asked, because the three calls for one wallet may overlap.
function fakeServer(answer: (asked: Asked) => Answer) {
  const asked: Asked[] = [];
  let turns = 0;
  const solana = createSolanaWallets({
    rpcUrl: RPC_URL,
    rateLimit: (task) => {
      turns += 1;
      return task();
    },
    fetch: async (request) => {
      const question = (await request.json()) as Asked;
      asked.push(question);
      const reply = answer(question);
      if (reply instanceof Error) throw reply;
      return reply instanceof Response ? reply : Response.json(reply);
    },
  });
  return { solana, asked, turns: () => turns };
}

const at = (slot: number, value: unknown) => ({ result: { context: { slot }, value } });
const account = (pubkey: string, mint: string, amount: string) => ({
  pubkey,
  account: { data: { parsed: { info: { mint, tokenAmount: { amount } } } } },
});

function holding(lamports: unknown, splToken: object[] = [], token2022: object[] = []) {
  return fakeServer(({ method, params }) => {
    if (method === "getBalance") return at(12, lamports);
    return params[1].programId === SPL_TOKEN ? at(10, splToken) : at(11, token2022);
  });
}

describe("getHoldings", () => {
  test("reads the real answers: SOL and the tokens of both token programs", async () => {
    const real = await realAnswers();
    const { solana } = fakeServer(({ method, params }) => {
      if (method === "getBalance") return real.balance;
      return params[1].programId === SPL_TOKEN ? real.splToken : real.token2022;
    });

    const { slot, amounts, accounts } = await solana.getHoldings(WALLET);

    // The oldest of the three answers.
    expect(slot).toBe(485_516_749n);
    expect(Object.fromEntries(amounts)).toEqual({
      [SOL.mint]: 839_531_423_308n,
      [USDC.mint]: 1_666_435_430_978n,
      DvjbEsdca43oQcw2h3HW1CT7N3x5vRcr3QrvTUHnXvgV: 12_774_355_842_937_652n,
      BnaQtkz3TkLbPUvE6kDjPeDwY8m9B1Ys4159HMx6fngy: 1n,
      [PUMP]: 34_969_810_974_442n,
      "9ecU39274sxf8KZCZJgAMnWXyEg5bj6GHo3oaMQYpump": 1_000_000n,
    });
    // An empty account is still one: its history can hold what's missing.
    expect(accounts).toHaveLength(6);
    expect(accounts).toContainEqual({
      address: "Dxon6XJzaPnRD52XHkokKoQ6A4FJjPiNHoyAVkLtDuxY",
      mint: "2qEHjDLDLbuBgRYvsxhc5D6uDWAivNFZGan56P1tpump",
    });
  });

  test("asks three questions about the wallet, at confirmed, and each waits for its turn", async () => {
    const { solana, asked, turns } = holding(0);
    await solana.getHoldings(WALLET);
    const options = { encoding: "jsonParsed", commitment: "confirmed" };
    expect(asked).toHaveLength(3);
    expect(asked).toEqual(
      expect.arrayContaining([
        {
          jsonrpc: "2.0",
          id: 1,
          method: "getBalance",
          params: [WALLET, { commitment: "confirmed" }],
        },
        {
          jsonrpc: "2.0",
          id: 1,
          method: "getTokenAccountsByOwner",
          params: [WALLET, { programId: SPL_TOKEN }, options],
        },
        {
          jsonrpc: "2.0",
          id: 1,
          method: "getTokenAccountsByOwner",
          params: [WALLET, { programId: TOKEN_2022 }, options],
        },
      ]),
    );
    expect(turns()).toBe(3);
  });

  test("adds up two accounts of one token, and wrapped SOL to SOL", async () => {
    const { solana } = holding(5, [
      account("one", USDC.mint, "10"),
      account("two", USDC.mint, "7"),
      account("wrapped", SOL.mint, "3"),
    ]);
    const { slot, amounts } = await solana.getHoldings(WALLET);
    expect(Object.fromEntries(amounts)).toEqual({ [USDC.mint]: 17n, [SOL.mint]: 8n });
    // One of the token answers was older than the balance.
    expect(slot).toBe(10n);
  });

  test("an empty wallet holds nothing", async () => {
    const { solana } = holding(0, [account("one", USDC.mint, "0")]);
    const { amounts } = await solana.getHoldings(WALLET);
    expect(amounts.size).toBe(0);
  });

  test("keeps every digit of a token amount", async () => {
    const { solana } = holding(0, [account("one", "made-up", "18446744073709551615")]);
    const { amounts } = await solana.getHoldings(WALLET);
    expect(amounts.get("made-up")).toBe(18_446_744_073_709_551_615n);
  });

  test("refuses a SOL balance that JSON can't hold exactly", async () => {
    const { solana } = holding(2 ** 53 + 2);
    await expect(solana.getHoldings(WALLET)).rejects.toThrow("shape we don't know");
  });
});

describe("getHistory", () => {
  test("reads the real answer, newest first", async () => {
    const real = await realAnswers();
    const { solana, asked } = fakeServer(() => real.history);
    const history = await solana.getHistory(WALLET);
    expect(history.map(({ slot }) => slot)).toEqual([485_516_726n, 485_516_722n, 485_516_715n]);
    expect(history[0]?.signature).toStartWith("29Led8ySnqN4wAaDZ88D");
    expect(asked).toEqual([
      {
        jsonrpc: "2.0",
        id: 1,
        method: "getSignaturesForAddress",
        params: [WALLET, { limit: 1_000, commitment: "confirmed" }],
      } as Asked,
    ]);
  });

  test("goes on after a signature", async () => {
    const { solana, asked } = fakeServer(() => ({ result: [] }));
    expect(await solana.getHistory(WALLET, { before: "made-up-signature" })).toEqual([]);
    expect(asked[0]?.params[1]).toEqual({
      limit: HISTORY_PAGE,
      commitment: "confirmed",
      before: "made-up-signature",
    });
  });
});

describe("getTransaction", () => {
  test("gives the transaction as the server sent it", async () => {
    const transaction = { slot: 5, meta: { fee: 5_000, err: null }, more: [1, "2"] };
    const { solana, asked, turns } = fakeServer(() => ({ result: transaction }));
    expect(await solana.getTransaction("made-up-signature")).toEqual(transaction);
    expect(asked).toEqual([
      {
        jsonrpc: "2.0",
        id: 1,
        method: "getTransaction",
        params: [
          "made-up-signature",
          { encoding: "json", maxSupportedTransactionVersion: 1, commitment: "confirmed" },
        ],
      } as Asked,
    ]);
    expect(turns()).toBe(1);
  });

  test("is null when the server doesn't have it", async () => {
    const { solana } = fakeServer(() => ({ jsonrpc: "2.0", id: 1, result: null }));
    expect(await solana.getTransaction("made-up-signature")).toBeNull();
  });
});

describe("a server that fails", () => {
  test("an address that can't be used isn't shown either", async () => {
    const solana = createSolanaWallets({ rpcUrl: "test-key-0123", rateLimit: (task) => task() });
    const error = await solana.getHistory(WALLET).catch((caught: unknown) => caught);
    expect((error as Error).message).toBe("The Solana server didn't answer (TypeError)");
    expect(Bun.inspect(error)).not.toContain("test-key-0123");
  });

  test.each<[string, Answer, string]>([
    ["answers 429", new Response("", { status: 429 }), "The Solana server answered 429"],
    ["answers an error", { error: { code: -32_005 } }, "The Solana server answered error -32005"],
    ["answers nothing we know", {}, "The Solana server answered in a shape we don't know"],
    [
      "doesn't answer JSON",
      new Response("<html>"),
      "The Solana server answered in a shape we don't know",
    ],
    [
      "is gone",
      new TypeError(`no route to ${RPC_URL}`),
      "The Solana server didn't answer (TypeError)",
    ],
  ])("fails when it %s, without showing its address", async (_, answer, message) => {
    const { solana } = fakeServer(() => (answer instanceof Response ? answer.clone() : answer));
    const calls = [
      () => solana.getHoldings(WALLET),
      () => solana.getHistory(WALLET),
      () => solana.getTransaction("made-up-signature"),
    ];
    for (const call of calls) {
      const error = await call().catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toBe(message);
      expect(Bun.inspect(error)).not.toContain("test-key-0123");
    }
  });
});
