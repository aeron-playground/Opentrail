import { z } from "zod";

const TIMEOUT_MS = 10_000;

const ErrorSchema = z.object({ error: z.object({ code: z.number() }) });

export type SolanaOptions = {
  // A provider's address carries its key, so no error message shows it.
  rpcUrl: string;
  // Tests answer in place of the server.
  fetch?: (request: Request) => Promise<Response>;
};

/** The pause between two calls that a server's limits allow. */
export function solanaCallGapMs(rpcUrl: string): number {
  // Solana's public servers take 10 calls of one kind per window, and then answer 429.
  // Helius' free plan allows 10 calls a second, and the API needs some of those too.
  return new URL(rpcUrl).hostname.endsWith(".solana.com") ? 1_100 : 250;
}

/** Asks a Solana server one question, and checks the shape of its answer. */
export type SolanaCall = <T>(method: string, params: unknown[], result: z.ZodType<T>) => Promise<T>;

export function createSolanaCall({ rpcUrl, fetch: send = fetch }: SolanaOptions): SolanaCall {
  return async (method, params, result) => {
    const ask = async () =>
      send(
        new Request(rpcUrl, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        }),
      );
    const response = await ask().catch(noAnswer);
    if (!response.ok) {
      throw new Error(`The Solana server answered ${response.status}`);
    }
    const body: unknown = await response.json().catch((error: unknown) => {
      // Not JSON at all: undefined fits no shape below.
      return error instanceof SyntaxError ? undefined : noAnswer(error);
    });
    const failure = ErrorSchema.safeParse(body);
    if (failure.success) {
      throw new Error(`The Solana server answered error ${failure.data.error.code}`);
    }
    const parsed = z.object({ result }).safeParse(body);
    if (!parsed.success) {
      throw new Error("The Solana server answered in a shape we don't know");
    }
    return parsed.data.result;
  };
}

// Only the kind of error: its message and cause can hold the address.
function noAnswer(error: unknown): never {
  const name = error instanceof Error ? error.name : "Error";
  throw new Error(`The Solana server didn't answer (${name})`);
}
