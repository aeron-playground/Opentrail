import { CheckCircleIcon } from "@phosphor-icons/react/CheckCircle";
import { WarningCircleIcon } from "@phosphor-icons/react/WarningCircle";
import { XIcon } from "@phosphor-icons/react/X";
import { Link } from "@tanstack/react-router";
import { Button, buttonVariants } from "../../components/ui/button";
import { cn } from "../../lib/cn";
import { type RunningTrade, useRunningTrade } from "./running-trade";
import { doneWords } from "./trade-words";

/** On every page: how the trade is going, while no screen shows it. It never leaves by itself. */
export function TradeNotice({ onClosed }: { onClosed: () => void }) {
  const { trade, open, onScreen, askToShow, clear } = useRunningTrade();
  const shown = onScreen ? null : trade;
  const Icon =
    shown === null || open
      ? null
      : shown.progress.step === "confirmed"
        ? CheckCircleIcon
        : WarningCircleIcon;
  return (
    <div
      className={cn(
        shown !== null &&
          "sticky bottom-[calc(57px+env(safe-area-inset-bottom))] z-10 border-line border-t bg-paper px-4 py-2 group-has-data-trade-bar/shell:bottom-[calc(127px+env(safe-area-inset-bottom))] lg:fixed lg:right-4 lg:bottom-4 lg:max-w-sm lg:rounded-control lg:border lg:shadow-float lg:group-has-data-trade-bar/shell:bottom-4",
      )}
    >
      <div className="mx-auto flex max-w-feed items-center gap-2">
        {Icon !== null && <Icon size={20} aria-hidden="true" className="shrink-0" />}
        {/* Always in the page, so its words are read out when they appear. */}
        <p role="status" className="min-w-0 flex-1 empty:hidden">
          {shown !== null && wordsFor(shown, open)}
        </p>
        {shown !== null && (
          <Link
            to="/token/$mint"
            params={{ mint: shown.token.mint }}
            onClick={askToShow}
            className={buttonVariants({ variant: "secondary" })}
          >
            View<span className="sr-only">{` your ${shown.token.symbol} trade`}</span>
          </Link>
        )}
        {shown !== null && !open && (
          <Button
            variant="ghost"
            size="icon"
            aria-label="Close"
            onClick={() => {
              clear();
              onClosed();
            }}
          >
            <XIcon size={20} aria-hidden="true" />
          </Button>
        )}
      </div>
    </div>
  );
}

function wordsFor({ quote, token, progress }: RunningTrade, open: boolean): string {
  if (open) {
    return `${quote.side === "buy" ? "Buying" : "Selling"} ${token.symbol}…`;
  }
  return progress.step === "confirmed"
    ? doneWords(quote, token)
    : `Your ${token.symbol} trade didn't go through.`;
}
