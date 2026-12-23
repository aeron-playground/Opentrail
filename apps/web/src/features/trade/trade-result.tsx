import { CheckCircleIcon } from "@phosphor-icons/react/CheckCircle";
import { WarningCircleIcon } from "@phosphor-icons/react/WarningCircle";
import { formatBps, formatExactTime } from "@repo/format";
import { ERRORS, SWAP_EXPIRED_MESSAGE, SWAP_FAILURE_MESSAGES } from "@repo/shared";
import { Link } from "@tanstack/react-router";
import type { RefCallback } from "react";
import { Button, buttonVariants } from "../../components/ui/button";
import { ApiError } from "../../lib/api";
import { explorerUrl } from "../../lib/explorer";
import { Row } from "./row";
import type { Progress, RunningTrade } from "./running-trade";
import type { NotSent } from "./send-trade";
import { costInSol, costInUsd, tradeWords } from "./trade-words";
import { useSolPrice } from "./use-sol-price";

type Action = "done" | "again" | "review" | "add-sol" | "explorer";
type Result = {
  words: string;
  note?: string;
  look: "waiting" | "good" | "problem";
  /** The first one stands out. */
  actions: Action[];
  signature?: string | null;
};

/** Where a trade stands, from the press to its receipt or what went wrong. */
export function TradeResult({
  running,
  headingRef,
  onDone,
  onAgain,
  onReviewAgain,
}: {
  running: RunningTrade;
  headingRef: RefCallback<HTMLElement>;
  onDone: () => void;
  onAgain: () => void;
  onReviewAgain: () => void;
}) {
  const { words, note, look, actions, signature } = resultOf(running);
  const Icon = { waiting: null, good: CheckCircleIcon, problem: WarningCircleIcon }[look];
  const press = { done: onDone, again: onAgain, review: onReviewAgain };
  return (
    <div className="flex flex-col gap-4">
      <div role="status" className="flex flex-col gap-1">
        <h2
          ref={headingRef}
          tabIndex={-1}
          className="flex items-start gap-2 font-semibold text-section outline-none"
        >
          {Icon !== null && <Icon size={24} aria-hidden="true" className="mt-px shrink-0" />}
          {words}
        </h2>
        {note !== undefined && <p className="text-ink-2">{note}</p>}
      </div>
      {look !== "problem" && <Numbers running={running} />}
      {actions.length > 0 && (
        <div className="flex flex-wrap gap-3">
          {actions.map((action, index) => {
            const variant = index === 0 && action !== "explorer" ? "primary" : "secondary";
            if (action === "explorer") {
              return <ExplorerLink key={action} signature={signature ?? null} />;
            }
            return action === "add-sol" ? (
              <Link key={action} to="/deposit" className={buttonVariants({ variant })}>
                Add SOL
              </Link>
            ) : (
              <Button key={action} variant={variant} onClick={press[action]}>
                {{ done: "Done", again: "Try again", review: "Review again" }[action]}
              </Button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function resultOf({ quote, token, progress }: RunningTrade): Result {
  switch (progress.step) {
    case "signing":
      return { look: "waiting", words: "Signing in your wallet…", actions: [] };
    case "sending":
      return { look: "waiting", words: "Sending your trade…", actions: [] };
    case "unsure":
      return {
        look: "waiting",
        words: "We lost the connection. We're checking if your trade went through.",
        actions: [],
      };
    case "confirming":
      return progress.slow
        ? {
            look: "waiting",
            words: "This takes longer than usual. We're still checking.",
            actions: ["explorer"],
            signature: progress.signature,
          }
        : {
            look: "waiting",
            words: "Waiting for Solana to confirm…",
            note: "You don't have to wait here. The trade goes on.",
            actions: [],
          };
    case "confirmed": {
      const { gives, getsAbout } = tradeWords(quote, token);
      return {
        look: "good",
        words: quote.side === "buy" ? `Bought about ${getsAbout}` : `Sold ${gives}`,
        note: "The exact amount is on the explorer.",
        actions: ["done", "explorer"],
        signature: progress.status.signature,
      };
    }
    case "failed":
      return failed(progress.status);
    case "expired":
      return {
        look: "problem",
        words: progress.status.message ?? SWAP_EXPIRED_MESSAGE,
        actions: ["again"],
      };
    case "not-sent":
      return notSent(progress.reason);
  }
}

type Ended = Extract<Progress, { status: unknown }>["status"];

function failed({ reason, message, signature }: Ended): Result {
  const look = "problem";
  const words = message ?? SWAP_FAILURE_MESSAGES[reason ?? "unknown"];
  switch (reason) {
    case "slippage":
      return { look, words, actions: ["again"] };
    case "insufficient_sol":
      return { look, words, actions: ["add-sol", "again"] };
    case "frozen":
      return { look, words, actions: ["done"] };
    // Also a reason that's newer than this app.
    default:
      return { look, words, actions: ["again", "explorer"], signature };
  }
}

function notSent({ why, error }: NotSent): Result {
  const look = "problem";
  switch (why) {
    case "signing":
      return {
        look,
        words: "Your trade wasn't signed, so nothing was sent.",
        actions: ["again"],
      };
    case "price_expired":
      return { look, words: ERRORS.QUOTE_EXPIRED.message, actions: ["review"] };
    case "never_arrived":
      return {
        look,
        words: "Your trade didn't reach us, so nothing was sent.",
        actions: ["again"],
      };
    case "refused":
      return {
        look,
        words: error instanceof ApiError ? error.message : ERRORS.INTERNAL.message,
        actions: ["again"],
      };
  }
}

// While it runs, what the trade is. Once it's done, the receipt.
function Numbers({ running: { quote, token, progress } }: { running: RunningTrade }) {
  const solPrice = useSolPrice();
  const { gives, getsAbout, price } = tradeWords(quote, token);
  const buying = quote.side === "buy";
  if (progress.step !== "confirmed") {
    return (
      <dl className="text-body">
        <Row label={buying ? "You pay" : "You sell"}>{gives}</Row>
        <Row label="You get about">{getsAbout}</Row>
      </dl>
    );
  }
  const accounts = BigInt(quote.accountRentLamports);
  return (
    <dl className="text-body">
      {buying ? <Row label="You paid">{gives}</Row> : <Row label="You got about">{getsAbout}</Row>}
      {price !== null && <Row label="Price">{price}</Row>}
      {quote.feeBps > 0 && (
        <Row label={`Platform fee (${formatBps(quote.feeBps)})`}>
          {costInUsd(BigInt(quote.feeUsdcMicro))}
        </Row>
      )}
      {quote.providerFeeBps > 0 && (
        <Row label="Swap provider's fee">{formatBps(quote.providerFeeBps)}</Row>
      )}
      <Row label="Network fee, at most">
        {costInSol(BigInt(quote.networkFeeLamports), solPrice)}
      </Row>
      {accounts > 0n && (
        <Row label="New token accounts (one time)">{costInSol(accounts, solPrice)}</Row>
      )}
      <Row label="Time">{formatExactTime(progress.at)}</Row>
    </dl>
  );
}

function ExplorerLink({ signature }: { signature: string | null }) {
  return signature === null ? null : (
    <a
      href={explorerUrl(signature)}
      target="_blank"
      rel="noreferrer"
      className={buttonVariants({ variant: "secondary" })}
    >
      View on explorer<span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}
