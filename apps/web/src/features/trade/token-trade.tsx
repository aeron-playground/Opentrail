import { PauseCircleIcon } from "@phosphor-icons/react/PauseCircle";
import { ERRORS } from "@repo/shared";
import { SOL, USDC } from "@repo/solana";
import { useQueryClient } from "@tanstack/react-query";
import {
  type ReactNode,
  type RefCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Button } from "../../components/ui/button";
import { Sheet } from "../../components/ui/sheet";
import { Skeleton } from "../../components/ui/skeleton";
import { isApiError } from "../../lib/api";
import { cn } from "../../lib/cn";
import { useMediaQuery } from "../../lib/use-media-query";
import { useAuth } from "../auth/auth-context";
import { SIGN_IN_UNAVAILABLE, useSignIn } from "../auth/sign-in";
import { tokenQueryKey } from "../tokens/query-keys";
import type { TokenDetail } from "../tokens/use-token";
import { useBalances } from "../wallet/use-balances";
import type { Side } from "./amount";
import { ReviewTrade } from "./review-trade";
import { useRunningTrade } from "./running-trade";
import { TradeForm } from "./trade-form";
import { TradeResult } from "./trade-result";
import { useTrade } from "./use-trade";
import { useTradingStatus } from "./use-trading-status";

// The same width as Tailwind's lg, where the page gets its second column.
const WIDE = "(min-width: 1024px)";

/** Less time on the screen than this, and a result may not have been read. */
const READ_MS = 1_000;

/** Buying and selling this token: a column on wide screens, a bar and a sheet on the others. */
export function TokenTrade({ token }: { token: TokenDetail }) {
  const wide = useMediaQuery(WIDE);
  const { trade } = useRunningTrade();
  const { openSignIn } = useSignIn();
  const isMoney = token.mint === USDC.mint;
  const buyable = token.isListed && token.safety.level !== "high_risk" && !isMoney;
  const holding = useHolding(token.mint, !buyable && !isMoney);
  // A token can be taken off the list while a trade in it runs. That trade is still shown.
  if (buyable || holding === "some" || trade?.token.mint === token.mint) {
    return <OpenTrade token={token} wide={wide} sellOnly={!buyable} />;
  }
  const words =
    holding === "loading" ? (
      <div role="status">
        <span className="sr-only">Loading your balance</span>
        <Skeleton className="h-5 w-48" />
      </div>
    ) : (
      <div className="flex flex-col items-start gap-4">
        <p className="text-ink-2">
          {ERRORS.TOKEN_NOT_SUPPORTED.message}
          {holding === "signed-out" && " If you have some, sign in to sell it."}
          {holding === "unavailable" && ` ${SIGN_IN_UNAVAILABLE}`}
        </p>
        {holding === "signed-out" && (
          <Button variant="secondary" onClick={openSignIn}>
            Sign in to sell
          </Button>
        )}
      </div>
    );
  return wide ? (
    <TradeColumn label={`Trade ${token.symbol}`}>{words}</TradeColumn>
  ) : (
    <div className="mx-auto max-w-feed px-4 pb-8">{words}</div>
  );
}

/** Whether the person has any of a token that can only be sold. */
function useHolding(
  mint: string,
  wanted: boolean,
): "some" | "none" | "loading" | "signed-out" | "unavailable" {
  const { status } = useAuth();
  const { data, errorUpdateCount } = useBalances({
    // SOL is always in the answer.
    mint: mint === SOL.mint ? undefined : mint,
    enabled: wanted,
  });
  if (!wanted) {
    return "none";
  }
  if (status !== "signed-in") {
    return status;
  }
  if (data === undefined) {
    // Maybe some: a balance we can't read must not lock a holder out. The form tries again.
    return errorUpdateCount > 0 ? "some" : "loading";
  }
  const held = data.balances.find(({ token }) => token.mint === mint);
  return BigInt(held?.amountRaw ?? "0") > 0n ? "some" : "none";
}

function OpenTrade({
  token,
  wide,
  sellOnly,
}: {
  token: TokenDetail;
  wide: boolean;
  sellOnly: boolean;
}) {
  const [sheetOpen, setSheetOpen] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const titleId = useId();
  const { trade: last, open, confirm, clear, setOnScreen, asked, answerAsked } = useRunningTrade();
  const running = last?.token.mint === token.mint ? last : null;
  const { paused, checkAgain } = useTradingStatus();
  // Held here, above both places for the form, so turning a tablet keeps the amount and the price.
  // A trade that was made has used its price: this drops it, and the form asks for a new one.
  const trade = useTrade(token, (wide || sheetOpen) && running === null && !paused, sellOnly);
  const title = `Trade ${token.symbol}`;

  // After signing out, the next person here may be someone else. When buying ends, the amount goes.
  if (reviewing && (trade.balance === "signed-out" || trade.text === "")) {
    setReviewing(false);
  }
  const view = running !== null ? "result" : paused ? "paused" : reviewing ? "review" : "form";

  // A price can be refused for something this page doesn't know yet: a pause, or a token that
  // can't be bought any more. Looking again shows the right panel.
  const refusal = trade.quote.state === "failed" ? trade.quote.error : null;
  const isPause = isApiError(refusal, "FEATURE_DISABLED");
  const isToken = isApiError(refusal, "TOKEN_NOT_SUPPORTED");
  const queryClient = useQueryClient();
  useEffect(() => {
    if (isPause) {
      checkAgain();
    }
  }, [isPause, checkAgain]);
  useEffect(() => {
    if (isToken) {
      void queryClient.invalidateQueries({ queryKey: tokenQueryKey(token.mint) });
    }
  }, [isToken, queryClient, token.mint]);

  // The keyboard's place goes along to the next view, but isn't taken when the page opens.
  const place = useRef<HTMLElement | null>(null);
  const setPlace = (element: HTMLElement | null) => {
    place.current = element;
  };
  const shown = useRef(view);
  const panel = useRef<HTMLDivElement>(null);
  const wasHere = useRef(false);
  useEffect(() => {
    // Noted when it moves: once the form is gone, nobody can tell that it was in there.
    const note = ({ target }: FocusEvent) => {
      wasHere.current = target instanceof Node && panel.current?.contains(target) === true;
    };
    document.addEventListener("focusin", note);
    return () => document.removeEventListener("focusin", note);
  }, []);
  useEffect(() => {
    if (shown.current !== view) {
      // A pause comes and goes by itself, so it takes the keyboard's place only from this panel.
      const byItself = view === "paused" || shown.current === "paused";
      shown.current = view;
      if (!byItself || wasHere.current) {
        place.current?.focus();
      }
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

  const current =
    running !== null ? (
      <TradeResult
        running={running}
        headingRef={setPlace}
        onDone={backToForm}
        onAgain={backToForm}
        onReviewAgain={() => {
          backToForm();
          // After another page the amount is gone: the check above then shows the form.
          setReviewing(true);
        }}
      />
    ) : view === "paused" ? (
      <Paused textRef={setPlace} />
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
        sellOnly={sellOnly}
        formRef={setPlace}
        waitsFor={open && last !== null ? last.token.symbol : null}
        onReview={() => {
          trade.touch();
          setReviewing(true);
        }}
      />
    );

  const body = <div ref={panel}>{current}</div>;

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
        {view === "paused" ? (
          <div className="mx-auto max-w-feed">
            <Paused />
          </div>
        ) : (
          <div className={cn("mx-auto grid max-w-feed gap-3", !sellOnly && "grid-cols-2")}>
            {!sellOnly && (
              <Button variant="buy" onClick={() => openSheet("buy")}>
                Buy
              </Button>
            )}
            <Button variant="sell" onClick={() => openSheet("sell")}>
              Sell
            </Button>
          </div>
        )}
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

function Paused({ textRef }: { textRef?: RefCallback<HTMLElement> }) {
  return (
    <p ref={textRef} tabIndex={-1} className="flex items-start gap-2 outline-none">
      <PauseCircleIcon size={20} aria-hidden="true" className="mt-px shrink-0" />
      Trading is paused right now. Your tokens stay in your wallet.
    </p>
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
