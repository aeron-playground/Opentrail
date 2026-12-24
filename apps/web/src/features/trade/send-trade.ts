// Signs a trade, sends it, and finds out for certain whether it was sent. A lost answer isn't a
// "no": the trade may be on its way, so then only its status decides.
import type { components } from "@repo/api-client";
import { type ApiClient, ApiError, unwrap } from "../../lib/api";
import type { Quote } from "./amount";

export type SwapStatus = components["schemas"]["SwapStatus"];

export const TRADE_TIMING = {
  /** A wallet that takes longer than this didn't sign. */
  signMs: 20_000,
  askAgainMs: 2_000,
  /** The API refuses a trade whose price is older than this. */
  sendableMs: 20_000,
  /** Past this, a trade the API doesn't have can't be sent any more. */
  surelyOverMs: 25_000,
  /** Solana usually needs a few seconds. */
  slowMs: 60_000,
};
const MAX_SENDS_AGAIN = 3;

/** "unsure": the answer got lost, and we're finding out whether the trade went through. */
export type SendStep = "signing" | "sending" | "unsure";
export type NotSent = {
  why: "signing" | "price_expired" | "refused" | "never_arrived";
  error?: unknown;
};
export type SendResult = { sent: SwapStatus } | { notSent: NotSent };

/** Resolves once it's certain, however long that takes; null when `signal` stopped it. */
export async function sendTrade({
  quote,
  sign,
  api,
  onStep,
  signal,
}: {
  quote: Pick<Quote, "id" | "transaction">;
  sign: (transaction: string) => Promise<string>;
  api: ApiClient;
  onStep: (step: SendStep) => void;
  signal: AbortSignal;
}): Promise<SendResult | null> {
  // The date can jump when a computer corrects its clock. This one can't.
  const pressedAt = performance.now();
  const sincePress = () => performance.now() - pressedAt;
  const params = { path: { id: quote.id } };

  onStep("signing");
  let signed: string;
  try {
    signed = await within(TRADE_TIMING.signMs, sign(quote.transaction));
  } catch (error) {
    return signal.aborted ? null : { notSent: { why: "signing", error } };
  }
  if (signal.aborted) {
    return null;
  }

  const send = async () =>
    unwrap(await api.POST("/v1/swaps/{id}/submit", { params, body: { transaction: signed } }));
  onStep("sending");
  try {
    return { sent: await send() };
  } catch (error) {
    if (isRefusal(error)) {
      const why = error.code === "QUOTE_EXPIRED" ? "price_expired" : "refused";
      return { notSent: { why, error } };
    }
  }

  onStep("unsure");
  for (let sentAgain = 0; !signal.aborted; ) {
    const askedAt = sincePress();
    const status = await answerOf(api.GET("/v1/swaps/{id}", { params }).then(unwrap));
    if (status !== null && status.status !== "built") {
      return { sent: status };
    }
    if (status !== null && askedAt >= TRADE_TIMING.surelyOverMs) {
      return { notSent: { why: "never_arrived" } };
    }
    const sendable = sincePress() < TRADE_TIMING.sendableMs && sentAgain < MAX_SENDS_AGAIN;
    if (status !== null && sendable && !signal.aborted) {
      sentAgain += 1;
      // The same signed trade: Solana runs it once, and the API takes it once.
      const sent = await answerOf(send());
      if (sent !== null) {
        return { sent };
      }
    }
    await new Promise((resolve) => setTimeout(resolve, TRADE_TIMING.askAgainMs));
  }
  return null;
}

// Only our API's own "no" counts. A proxy's error page may hide that the API took the trade.
const isRefusal = (error: unknown): error is ApiError =>
  error instanceof ApiError &&
  error.status >= 400 &&
  error.status < 500 &&
  error.code !== "UNKNOWN";

const answerOf = <T>(answer: Promise<T>): Promise<T | null> => answer.catch(() => null);

async function within<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tooLate = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`No answer in ${ms} ms.`)), ms);
  });
  try {
    return await Promise.race([work, tooLate]);
  } finally {
    clearTimeout(timer);
  }
}
