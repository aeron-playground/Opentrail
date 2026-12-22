import { ERRORS } from "@repo/shared";
import { USDC } from "@repo/solana";
import { type ReactNode, useId, useState } from "react";
import { Button } from "../../components/ui/button";
import { Sheet } from "../../components/ui/sheet";
import { useMediaQuery } from "../../lib/use-media-query";
import type { TokenDetail } from "../tokens/use-token";
import type { Side } from "./amount";
import { TradeForm } from "./trade-form";
import { useTrade } from "./use-trade";

// The same width as Tailwind's lg, where the page gets its second column.
const WIDE = "(min-width: 1024px)";

const isTradable = (token: TokenDetail) =>
  token.isListed && token.safety.level !== "high_risk" && token.mint !== USDC.mint;

/** Buying and selling this token: a column on wide screens, a bar and a sheet on the others. */
export function TokenTrade({ token }: { token: TokenDetail }) {
  const wide = useMediaQuery(WIDE);
  if (isTradable(token)) {
    return <OpenTrade token={token} wide={wide} />;
  }
  const words = <p className="text-ink-2">{ERRORS.TOKEN_NOT_SUPPORTED.message}</p>;
  return wide ? (
    <TradeColumn label={`Trade ${token.symbol}`}>{words}</TradeColumn>
  ) : (
    <div className="mx-auto max-w-feed px-4 pb-8">{words}</div>
  );
}

function OpenTrade({ token, wide }: { token: TokenDetail; wide: boolean }) {
  const [sheetOpen, setSheetOpen] = useState(false);
  const titleId = useId();
  // Held here, above both places for the form, so turning a tablet keeps the amount and the price.
  const trade = useTrade(token, wide || sheetOpen);
  const title = `Trade ${token.symbol}`;

  if (wide) {
    return (
      <TradeColumn label={title}>
        <TradeForm token={token} trade={trade} />
      </TradeColumn>
    );
  }

  function open(side: Side) {
    trade.setSide(side);
    setSheetOpen(true);
  }

  return (
    <>
      {/* Room for the bar, so it never covers the end of the page. */}
      <div aria-hidden="true" className="h-17.5" />
      {/* Above the tab bar, which is 57 px high. */}
      <fieldset className="fixed inset-x-0 bottom-[calc(57px+env(safe-area-inset-bottom))] z-10 border-line border-t bg-paper px-4 py-3">
        <legend className="sr-only">Trade</legend>
        <div className="mx-auto grid max-w-feed grid-cols-2 gap-3">
          <Button variant="buy" onClick={() => open("buy")}>
            Buy
          </Button>
          <Button variant="sell" onClick={() => open("sell")}>
            Sell
          </Button>
        </div>
      </fieldset>
      <Sheet open={sheetOpen} onClose={() => setSheetOpen(false)} labelledBy={titleId}>
        <h2 id={titleId} className="mb-5 pr-10 font-semibold text-section">
          {title}
        </h2>
        {sheetOpen && <TradeForm token={token} trade={trade} />}
      </Sheet>
    </>
  );
}

function TradeColumn({ label, children }: { label: string; children: ReactNode }) {
  return (
    // What scrolls also cuts: the left padding leaves room for the focus rings.
    <aside
      aria-label={label}
      className="sticky top-0 -ml-4 max-h-dvh shrink-0 self-start overflow-y-auto px-4 py-10"
    >
      <div className="w-[calc(var(--container-panel)-1rem)]">{children}</div>
    </aside>
  );
}
