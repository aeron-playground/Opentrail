import { describe, expect, test } from "bun:test";
import {
  type Address,
  createNoopSigner,
  generateKeyPairSigner,
  type Instruction,
} from "@solana/kit";
import {
  getCloseAccountInstruction,
  getCreateAssociatedTokenIdempotentInstruction,
  getCreateAssociatedTokenInstruction,
  getSyncNativeInstruction,
} from "@solana-program/token";
import { SOL, TOKEN_PROGRAMS, USDC } from "./mints";
import { openedTokenAccounts } from "./opened-accounts";

// Throwaway addresses: they name nothing real. The instructions come from Solana's own library.
const someAddress = async () => (await generateKeyPairSigner()).address;
const owner = await someAddress();
const payer = createNoopSigner(owner);
const [first, second] = [await someAddress(), await someAddress()];

const opens = (ata: Address, mint: string, tokenProgram: string = TOKEN_PROGRAMS["spl-token"]) =>
  getCreateAssociatedTokenIdempotentInstruction({
    payer,
    ata,
    owner,
    mint: mint as Address,
    tokenProgram: tokenProgram as Address,
  });
const closes = (account: Address, programAddress: string = TOKEN_PROGRAMS["spl-token"]) =>
  getCloseAccountInstruction(
    { account, destination: owner, owner: payer },
    { programAddress: programAddress as Address },
  );
const opened = (setup: Instruction[], cleanup: Instruction[] = []) =>
  openedTokenAccounts({ setup, cleanup });

describe("openedTokenAccounts", () => {
  test("finds each account the swap opens, the stops on the way included", () => {
    expect(
      opened([opens(first, USDC.mint), opens(second, USDC.mint, TOKEN_PROGRAMS["token-2022"])]),
    ).toEqual([
      { account: first, tokenProgram: "spl-token" },
      { account: second, tokenProgram: "token-2022" },
    ]);
  });

  test("finds one opened the older way too", () => {
    const older = getCreateAssociatedTokenInstruction({
      payer,
      ata: first,
      owner,
      mint: USDC.mint as Address,
    });
    expect(opened([older])).toEqual([{ account: first, tokenProgram: "spl-token" }]);
    // Before it had a number, the same step came without any data.
    expect(opened([{ ...older, data: new Uint8Array() }])).toHaveLength(1);
  });

  test("leaves out an account closed in the same trade, like the one that wraps SOL", () => {
    expect(opened([opens(first, SOL.mint), opens(second, USDC.mint)], [closes(first)])).toEqual([
      { account: second, tokenProgram: "spl-token" },
    ]);
    expect(
      opened(
        [opens(first, USDC.mint, TOKEN_PROGRAMS["token-2022"])],
        [closes(first, TOKEN_PROGRAMS["token-2022"])],
      ),
    ).toEqual([]);
  });

  test("ignores steps that open or close nothing", () => {
    const sync = getSyncNativeInstruction({ account: first });
    expect(opened([sync])).toEqual([]);
    expect(opened([opens(first, USDC.mint)], [sync])).toHaveLength(1);
    // The same first byte as a close, from a program that isn't a token program.
    const other = {
      programAddress: second,
      accounts: closes(first).accounts,
      data: closes(first).data,
    };
    expect(opened([opens(first, USDC.mint)], [other])).toHaveLength(1);
  });

  test("counts an account once, however often the steps name it", () => {
    expect(opened([opens(first, USDC.mint), opens(first, USDC.mint)])).toHaveLength(1);
  });
});
