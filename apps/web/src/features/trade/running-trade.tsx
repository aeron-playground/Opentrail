// The one trade that's on its way. It's held above the pages, so closing the sheet or opening
// another page never loses it.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, type ReactNode, useContext, useEffect, useRef, useState } from "react";
import { unwrap } from "../../lib/api";
import { useApi } from "../../lib/api-context";
import { meQuery, useMe } from "../account/use-me";
import { useAuth } from "../auth/auth-context";
import { BALANCES_QUERY_KEY } from "../wallet/query-keys";
import type { Quote } from "./amount";
import { QUOTE_QUERY_KEY, TRADE_STATUS_QUERY_KEY } from "./query-keys";
import {
  type NotSent,
  type SendStep,
  type SwapStatus,
  sendTrade,
  TRADE_TIMING,
} from "./send-trade";
import type { TradeToken } from "./use-trade";

// The API gives the same balance for 5 seconds, so the first read can still be the old one.
const BALANCE_AGAIN_MS = 6_000;

export type Progress =
  | { step: SendStep }
  | { step: "not-sent"; reason: NotSent }
  /** Sent. `slow`: it takes longer than usual. */
  | { step: "confirming"; slow: boolean; signature: string | null }
  | { step: "confirmed" | "failed" | "expired"; status: SwapStatus; at: Date };

export type RunningTrade = { quote: Quote; token: TradeToken; progress: Progress };

export type RunningTradeControls = {
  /** The trade being made, or the last one until it's cleared. */
  trade: RunningTrade | null;
  /** From the press until it's certain how it ended. */
  open: boolean;
  /** Signs and sends this quote. Does nothing while a trade is open. */
  confirm: (quote: Quote, token: TradeToken) => void;
  /** Puts away a trade that ended. */
  clear: () => void;
  /** Whether a screen shows the trade now, so it isn't said in two places. */
  onScreen: boolean;
  setOnScreen: (onScreen: boolean) => void;
  /** Someone wants to see the trade: its token's page opens it, then says it did. */
  asked: boolean;
  askToShow: () => void;
  answerAsked: () => void;
};

const RunningTradeContext = createContext<RunningTradeControls | null>(null);

export function useRunningTrade(): RunningTradeControls {
  const controls = useContext(RunningTradeContext);
  if (!controls) {
    throw new Error("useRunningTrade needs a RunningTradeProvider above it.");
  }
  return controls;
}

type Press = { quote: Quote; token: TradeToken; phase: SendStep | "sent" | NotSent };

export function RunningTradeProvider({ children }: { children: ReactNode }) {
  const api = useApi();
  const auth = useAuth();
  const queryClient = useQueryClient();
  const address = useMe().data?.walletAddress;
  const [press, setPress] = useState<Press | null>(null);
  const [onScreen, setOnScreen] = useState(false);
  const [asked, setAsked] = useState(false);
  const sentId = press?.phase === "sent" ? press.quote.id : null;
  const status = useTradeStatus(sentId);
  const endedStatus = sentId !== null && hasEnded(status.data) ? status.data : null;
  const slow = useSlow(endedStatus === null ? sentId : null);
  const progress = press && progressOf();
  const open = progress !== null && progress.step !== "not-sent" && !("at" in progress);

  // These two change at once, not on the next render: two presses can come before that.
  const busy = useRef(false);
  const stop = useRef<AbortController | null>(null);
  useEffect(() => {
    if (press === null || !open) {
      busy.current = false;
    }
  }, [press, open]);

  useEffect(() => {
    if (auth.status === "signed-out") {
      stop.current?.abort();
      setPress(null);
    }
  }, [auth.status]);
  useEffect(() => () => stop.current?.abort(), []);

  // A failed trade also used the network fee. The second read goes on after the trade is cleared.
  const landedId = endedStatus !== null && endedStatus.status !== "expired" ? endedStatus.id : null;
  useEffect(() => {
    if (landedId !== null) {
      const readBalances = () =>
        void queryClient.invalidateQueries({ queryKey: BALANCES_QUERY_KEY });
      readBalances();
      setTimeout(readBalances, BALANCE_AGAIN_MS);
    }
  }, [landedId, queryClient]);

  function progressOf(): Progress | null {
    if (press === null) {
      return null;
    }
    if (typeof press.phase === "object") {
      return { step: "not-sent", reason: press.phase };
    }
    if (press.phase !== "sent") {
      return { step: press.phase };
    }
    return endedStatus === null
      ? { step: "confirming", slow, signature: status.data?.signature ?? null }
      : { step: endedStatus.status, status: endedStatus, at: new Date(status.dataUpdatedAt) };
  }

  function confirm(quote: Quote, token: TradeToken) {
    if (busy.current) {
      return;
    }
    busy.current = true;
    // A price works once. One that's being refreshed isn't dropped by itself.
    queryClient.removeQueries({ queryKey: QUOTE_QUERY_KEY });
    const controller = new AbortController();
    stop.current = controller;
    const { signal } = controller;
    const show = (phase: Press["phase"]) => {
      if (!signal.aborted) {
        setPress({ quote, token, phase });
      }
    };
    void sendTrade({
      quote,
      sign: async (transaction) => {
        // Loading the account can have failed when the page opened.
        const signer = address ?? (await queryClient.fetchQuery(meQuery(api))).walletAddress;
        return auth.signTransaction(transaction, signer);
      },
      api,
      onStep: show,
      signal,
    }).then((result) => {
      if (result === null || signal.aborted) {
        return;
      }
      if ("notSent" in result) {
        show(result.notSent);
        return;
      }
      queryClient.setQueryData([...TRADE_STATUS_QUERY_KEY, quote.id], result.sent);
      show("sent");
    });
  }

  const controls: RunningTradeControls = {
    trade: press && progress && { quote: press.quote, token: press.token, progress },
    open,
    confirm,
    clear: () => {
      if (!busy.current) {
        setPress(null);
      }
    },
    onScreen,
    setOnScreen,
    asked: asked && press !== null,
    askToShow: () => setAsked(true),
    answerAsked: () => setAsked(false),
  };
  return <RunningTradeContext.Provider value={controls}>{children}</RunningTradeContext.Provider>;
}

type EndedStatus = SwapStatus & { status: "confirmed" | "failed" | "expired" };

const hasEnded = (status: SwapStatus | undefined): status is EndedStatus =>
  status !== undefined && ["confirmed", "failed", "expired"].includes(status.status);

/** Where a sent trade stands. A live message only makes it look sooner, so there's one answer. */
function useTradeStatus(id: string | null) {
  const api = useApi();
  return useQuery({
    queryKey: [...TRADE_STATUS_QUERY_KEY, id],
    queryFn: async () =>
      unwrap(await api.GET("/v1/swaps/{id}", { params: { path: { id: id ?? "" } } })),
    enabled: ({ state }) => id !== null && !hasEnded(state.data),
    staleTime: TRADE_TIMING.askAgainMs,
    refetchInterval: TRADE_TIMING.askAgainMs,
    refetchIntervalInBackground: true,
    retry: false,
    networkMode: "always",
  });
}

/** Whether this trade has been on its way for longer than usual. */
function useSlow(id: string | null): boolean {
  const [slowId, setSlowId] = useState<string | null>(null);
  useEffect(() => {
    if (id === null) {
      return;
    }
    const timer = setTimeout(() => setSlowId(id), TRADE_TIMING.slowMs);
    return () => clearTimeout(timer);
  }, [id]);
  return id !== null && slowId === id;
}
