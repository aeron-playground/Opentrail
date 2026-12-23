import type { components } from "@repo/api-client";
import { type UseQueryResult, useQuery } from "@tanstack/react-query";
import { unwrap } from "../../lib/api";
import { useApi } from "../../lib/api-context";
import { useAuth } from "../auth/auth-context";
import { BALANCES_QUERY_KEY } from "./query-keys";

export type Balances = components["schemas"]["Balances"];

// While Add funds is open, ask every 5 seconds: the API serves the same answer for that long.
export const BALANCE_POLL_MS = 5_000;

/** USDC and SOL, then the token asked for. */
export function useBalances({
  pollMs,
  mint,
  enabled = true,
}: {
  pollMs?: number;
  mint?: string;
  enabled?: boolean;
} = {}): UseQueryResult<Balances> {
  const api = useApi();
  const { status } = useAuth();
  return useQuery({
    // Under the same start, so a live update refreshes every balance on the screen.
    queryKey: mint === undefined ? BALANCES_QUERY_KEY : [...BALANCES_QUERY_KEY, mint],
    queryFn: async () => unwrap(await api.GET("/v1/me/balances", { params: { query: { mint } } })),
    enabled: status === "signed-in" && enabled,
    refetchInterval: pollMs ?? false,
    // Without a connection it fails, so the screen can say so. Otherwise it would wait in silence.
    networkMode: "always",
    refetchOnReconnect: true,
  });
}
