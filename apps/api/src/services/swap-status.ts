// How a trade stands, in the words every client gets, and why a failed one failed.
import type { SwapIntent } from "@repo/db";
import {
  SWAP_EXPIRED_MESSAGE,
  SWAP_FAILURE_MESSAGES,
  SWAP_FAILURE_REASONS,
  type SwapFailureReason,
  type SwapStatus,
} from "@repo/shared";
import { TOKEN_PROGRAMS } from "@repo/solana";

export type SwapStatusView = {
  id: string;
  status: SwapStatus;
  // The transaction's id on Solana; null until it's submitted.
  signature: string | null;
  // Only on a failed trade.
  reason: SwapFailureReason | null;
  message: string | null;
};

/** The same fields the routes answer with and `swap.status` sends. */
export function swapStatusView(intent: SwapIntent): SwapStatusView {
  const reason =
    intent.status === "failed"
      ? (SWAP_FAILURE_REASONS.find((known) => known === intent.errorCode) ?? "unknown")
      : null;
  return {
    id: intent.id,
    status: intent.status,
    signature: intent.signature,
    reason,
    message:
      reason !== null
        ? SWAP_FAILURE_MESSAGES[reason]
        : intent.status === "expired"
          ? SWAP_EXPIRED_MESSAGE
          : null,
  };
}

// The same number means different things in different programs, so each is listed with its own.
const KNOWN_FAILURES: { programs: string[]; code: number; reason: SwapFailureReason }[] = [
  // Jupiter's SlippageToleranceExceeded.
  { programs: ["JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4"], code: 6001, reason: "slippage" },
  // Both token programs' AccountFrozen.
  { programs: Object.values(TOKEN_PROGRAMS), code: 17, reason: "frozen" },
  // The System Program's "insufficient lamports", such as for a new token account's rent.
  { programs: ["11111111111111111111111111111111"], code: 1, reason: "insufficient_sol" },
];
const FAILED_LINE = /^Program (\S+) failed: custom program error: 0x([0-9a-f]+)$/;

/**
 * Why a trade that landed failed. The first program the logs call failed is where it started; the
 * programs that called it fail after it, with the same number. Anything unclear is "unknown".
 */
export function failureReason({
  error,
  logs,
}: {
  error: unknown;
  logs: readonly string[];
}): SwapFailureReason {
  if (typeof error === "object" && error !== null && "InsufficientFundsForRent" in error) {
    return "insufficient_sol";
  }
  const first = logs.find((line) => /^Program \S+ failed: /.test(line));
  const [, program = "", code = ""] = first?.match(FAILED_LINE) ?? [];
  const known = KNOWN_FAILURES.find(
    (failure) => failure.programs.includes(program) && failure.code === Number.parseInt(code, 16),
  );
  return known?.reason ?? "unknown";
}
