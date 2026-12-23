import { useQuery } from "@tanstack/react-query";
import { useCallback } from "react";
import { unwrap } from "../../lib/api";
import { useApi } from "../../lib/api-context";
import { STATUS_QUERY_KEY } from "./query-keys";

const CHECK_MS = 60_000;

/** Whether trading is paused. Not known counts as "no": the API refuses trades itself anyway. */
export function useTradingStatus(): { paused: boolean; checkAgain: () => void } {
  const api = useApi();
  const { data, refetch } = useQuery({
    queryKey: STATUS_QUERY_KEY,
    queryFn: async () => unwrap(await api.GET("/v1/status")),
    refetchInterval: CHECK_MS,
    // The same for everyone, so it stays when someone signs out.
    meta: { public: true },
  });
  const checkAgain = useCallback(() => {
    void refetch({ cancelRefetch: false });
  }, [refetch]);
  return { paused: data?.trading.enabled === false, checkAgain };
}
