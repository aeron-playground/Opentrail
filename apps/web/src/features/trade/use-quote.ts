import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { unwrap } from "../../lib/api";
import { useApi } from "../../lib/api-context";
import { useDebouncedValue } from "../../lib/use-debounced-value";
import { useAuth } from "../auth/auth-context";
import type { Quote, Side } from "./amount";
import { QUOTE_QUERY_KEY } from "./query-keys";
import { useAsked } from "./use-asked";

export const QUOTE_TIMING = {
  /** Typing has stopped. */
  settleMs: 400,
  refreshMs: 15_000,
  /** The API refuses a trade with an older price. */
  usableMs: 20_000,
  /** Without a touch for this long, the price is paused: each one uses a shared, small limit. */
  idleMs: 60_000,
};

export type QuoteState =
  | { state: "none" | "loading" | "paused" }
  | { state: "ready"; quote: Quote }
  | { state: "failed"; error: Error };

/** The price of this trade, never of an earlier one, and never too old to use. */
export function useQuote({
  side,
  mint,
  amountRaw,
  slippageBps,
  inUse,
}: {
  side: Side;
  mint: string;
  amountRaw: bigint | null;
  slippageBps: number;
  inUse: boolean;
}): QuoteState & { refresh: () => void } {
  const api = useApi();
  const { status } = useAuth();
  const wanted = status === "signed-in" && amountRaw !== null;
  // One text for the whole trade, so a change to any part of it waits until typing stops.
  const trade = `${side}:${mint}:${amountRaw}:${slippageBps}`;
  const settled = useDebouncedValue(trade, QUOTE_TIMING.settleMs) === trade;

  const query = useQuery({
    queryKey: [...QUOTE_QUERY_KEY, trade],
    queryFn: async () =>
      unwrap(
        await api.POST("/v1/swaps/quote", {
          // A price that moves the market a lot is refused, and the person is told.
          body: { side, mint, amountRaw: String(amountRaw), slippageBps, acceptHighImpact: false },
        }),
      ),
    enabled: wanted && settled && inUse,
    staleTime: QUOTE_TIMING.refreshMs,
    // A first failure waits for the person. After a price, a failed refresh is tried again.
    refetchInterval: ({ state }) => state.data !== undefined && QUOTE_TIMING.refreshMs,
    retry: false,
    gcTime: 0,
    // Without a connection it fails at once, and doesn't ask by itself when that's back.
    networkMode: "always",
  });
  const fresh = useFresh(query.dataUpdatedAt, QUOTE_TIMING.usableMs);

  const [asked, ask] = useAsked();
  // A touch may have started a request just before the button did: that one is enough.
  const refresh = () => {
    if (wanted && settled) {
      ask(query.refetch({ cancelRefetch: false }));
    }
  };
  if (!wanted) {
    return { state: "none", refresh };
  }
  if (query.data !== undefined && fresh) {
    return { state: "ready", quote: query.data, refresh };
  }
  // Trying again by itself doesn't hide what went wrong: that would blink every 15 seconds.
  if (!settled || (query.fetchStatus !== "idle" && (asked || query.error === null))) {
    return { state: "loading", refresh };
  }
  return query.error === null
    ? { state: "paused", refresh }
    : { state: "failed", error: query.error, refresh };
}

// Counted from when the answer came, on one clock: the person's own may be hours off.
function useFresh(arrivedAt: number, usableMs: number): boolean {
  const [tooOld, setTooOld] = useState(0);
  useEffect(() => {
    const left = Math.max(0, arrivedAt + usableMs - Date.now());
    const timer = setTimeout(() => setTooOld(arrivedAt), left);
    return () => clearTimeout(timer);
  }, [arrivedAt, usableMs]);
  // The date is checked too: a sleeping laptop also stops its timers.
  return arrivedAt !== tooOld && Date.now() - arrivedAt < usableMs;
}
