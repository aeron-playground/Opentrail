import { LOG_LEVELS } from "@repo/server";
import { z } from "zod";

// Empty counts as unset, so a blank line in .env (HELIUS_API_KEY=) leaves the setting off.
const optional = z
  .string()
  .optional()
  .transform((value) => (value === "" ? undefined : value));

const PUBLIC_SOLANA_RPC_URL = "https://api.mainnet-beta.solana.com";

const indexerEnvSchema = z
  .object({
    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
    // Helius sends this value, unchanged, in the Authorization header of every delivery.
    HELIUS_WEBHOOK_SECRET: z.string().min(32, { error: "must be at least 32 characters" }),
    // With both, new users' wallets are added to the webhook. The key is a secret.
    HELIUS_API_KEY: optional,
    HELIUS_WEBHOOK_ID: optional,
    // A secret. Without it, prices come from Jupiter's keyless address, which it plans to retire.
    JUPITER_API_KEY: optional,
    // Where GeckoTerminal answers; the public API when unset.
    GECKOTERMINAL_BASE_URL: optional.pipe(z.url({ protocol: /^https$/ }).optional()),
    // The Solana server that says what wallets hold and who controls a token. Solana's public one is
    // fine for development; a provider's address carries its key, so it's never logged.
    SOLANA_RPC_URL: optional
      .pipe(z.url({ protocol: /^https?$/ }).optional())
      .transform((value) => value ?? PUBLIC_SOLANA_RPC_URL),
    PORT: z.coerce.number().int().min(1).max(65_535).default(3002),
    LOG_LEVEL: z.enum(LOG_LEVELS).default("info"),
  })
  .refine((env) => (env.HELIUS_API_KEY === undefined) === (env.HELIUS_WEBHOOK_ID === undefined), {
    error: "set both HELIUS_API_KEY and HELIUS_WEBHOOK_ID, or neither",
    path: ["HELIUS_WEBHOOK_ID"],
  });

export type IndexerEnv = z.infer<typeof indexerEnvSchema>;

type EnvSource = Record<string, string | undefined>;

export function readIndexerEnv(source: EnvSource = process.env): IndexerEnv {
  const result = indexerEnvSchema.safeParse(source);
  if (!result.success) {
    // prettifyError names the variable and the problem, never the value, so secrets stay out.
    throw new Error(
      `Invalid indexer settings:\n${z.prettifyError(result.error)}\n` +
        "Copy apps/indexer/.env.example to apps/indexer/.env and check the values.",
    );
  }
  return result.data;
}
