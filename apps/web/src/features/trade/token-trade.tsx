import { ERRORS } from "@repo/shared";
import { USDC } from "@repo/solana";
import { type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import { Sheet } from "../../components/ui/sheet";
import { useMediaQuery } from "../../lib/use-media-query";
import type { TokenDetail } from "../tokens/use-token";
import type { Side } from "./amount";
import { ReviewTrade } from "./review-trade";
import { useRunningTrade } from "./running-trade";
import { TradeForm } from "./trade-form";
import { TradeResult } from "./trade-result";
import { useTrade } from "./use-trade";

// The same width as Tailwind's lg, where the page gets its second column.
const WIDE = "(min-width: 1024px)";

/** Less time on the screen than this, and a result may not have been read. */
const READ_MS = 1_000;

const isTradable = (token: TokenDetail) =>
  token.isListed && token.safety.level !== "high_risk" && token.mint !== USDC.mint;

/** Buying and selling this token: a column on wide screens, a bar and a sheet on the others. */
export function TokenTrade({ token }: { token: TokenDetail }) {
  const wide = useMediaQuery(WIDE);
  const { trade } = useRunningTrade();
  // A token can be taken off the list while a trade in it runs. That trade is still shown.
  if (isTradable(token) || trade?.token.mint === token.mint) {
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
  const [reviewing, setReviewing] = useState(false);
  const titleId = useId();
  const { trade: last, open, confirm, clear, setOnScreen, asked, answerAsked } = useRunningTrade();
  const running = last?.token.mint === token.mint ? last : null;
  // Held here, above both places for the form, so turning a tablet keeps the amount and the price.
  // A trade that was made has used its price: this drops it, and the form asks for a new one.
  const trade = useTrade(token, (wide || sheetOpen) && running === null);
  const title = `Trade ${token.symbol}`;

  // After signing out, the next person here may be someone else.
  if (reviewing && trade.balance === "signed-out") {
    setReviewing(false);
  }
  const view = running !== null ? "result" : reviewing ? "review" : "form";
  // The keyboard's place goes along to the next view, but isn't taken when the page opens.
  const place = useRef<HTMLElement | null>(null);
  const setPlace = (element: HTMLElement | null) => {
    place.current = element;
  };
  const shown = useRef(view);
  useEffect(() => {
    if (shown.current !== view) {
      shown.current = view;
      place.current?.focus();
    }
  }, [view]);

  const onScreen = running !== null && (wide || sheetOpen);
  // Before the browser draws, so the notice never blinks.
  useLayoutEffect(() => {
    setOnScreen(onScreen);
    return () => setOnScreen(false);
  }, [onScreen, setOnScreen]);
  useEffect(() => {
    if (asked && running !== null) {
      setSheetOpen(!wide);
      place.current?.focus();
      answerAsked();
    }
  });

  const resultShown = onScreen && !open;
  const resultShownAt = useRef(0);
  useEffect(() => {
    if (resultShown) {
      resultShownAt.current = performance.now();
    }
  }, [resultShown]);
  const wasRead = () => resultShown && performance.now() - resultShownAt.current >= READ_MS;
  // Leaving the page is like Done, when the result was read.
  const leave = useRef(() => {});
  useEffect(() => {
    leave.current = () => {
      if (wasRead()) {
        clear();
      }
    };
  });
  useEffect(() => () => leave.current(), []);

  // An amount that was traded is used up. After anything else, it stays for another try.
  const isDone = running?.progress.step === "confirmed";
  useEffect(() => {
    if (isDone && trade.text !== "") {
      trade.setText("");
    }
  });

  function backToForm() {
    clear();
    setReviewing(false);
    trade.touch();
  }

  const body =
    running !== null ? (
      <TradeResult
        running={running}
        headingRef={setPlace}
        onDone={backToForm}
        onAgain={backToForm}
        onReviewAgain={() => {
          backToForm();
          setReviewing(true);
        }}
      />
    ) : view === "review" ? (
      <ReviewTrade
        token={token}
        trade={trade}
        headingRef={setPlace}
        onBack={() => setReviewing(false)}
        onConfirm={(quote) => {
          confirm(quote, token);
          setReviewing(false);
        }}
      />
    ) : (
      <TradeForm
        token={token}
        trade={trade}
        formRef={setPlace}
        waitsFor={open && last !== null ? last.token.symbol : null}
        onReview={() => {
          trade.touch();
          setReviewing(true);
        }}
      />
    );

  if (wide) {
    return <TradeColumn label={title}>{body}</TradeColumn>;
  }

  function openSheet(side: Side) {
    if (running === null) {
      trade.setSide(side);
      setReviewing(false);
    }
    setSheetOpen(true);
  }

  function closeSheet() {
    setSheetOpen(false);
    // A result that was read is put away. One that just came stays, like a trade that still runs.
    if (wasRead()) {
      backToForm();
    }
  }

  return (
    <>
      {/* Room for the bar, so it never covers the end of the page. */}
      <div aria-hidden="true" className="h-17.5" />
      {/* Above the tab bar, which is 57 px high. */}
      <fieldset
        data-trade-bar=""
        className="fixed inset-x-0 bottom-[calc(57px+env(safe-area-inset-bottom))] z-10 border-line border-t bg-paper px-4 py-3"
      >
        <legend className="sr-only">Trade</legend>
        <div className="mx-auto grid max-w-feed grid-cols-2 gap-3">
          <Button variant="buy" onClick={() => openSheet("buy")}>
            Buy
          </Button>
          <Button variant="sell" onClick={() => openSheet("sell")}>
            Sell
          </Button>
        </div>
      </fieldset>
      <Sheet open={sheetOpen} onClose={closeSheet} labelledBy={titleId}>
        <h2 id={titleId} className="mb-5 pr-10 font-semibold text-section">
          {title}
        </h2>
        {sheetOpen && body}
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
