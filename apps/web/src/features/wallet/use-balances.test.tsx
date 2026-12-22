import { expect, test } from "bun:test";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { AppProviders } from "../../app/app";
import { createQueryClient } from "../../app/query-client";
import { createWebApi } from "../../lib/api";
import { createFakeApi } from "../../test/fake-api";
import { createFakeAuth } from "../../test/fake-auth";
import { BALANCES_QUERY_KEY } from "./query-keys";
import { useBalances } from "./use-balances";

const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";

test("adds one token's balance, and live updates refresh it with the others", async () => {
  const auth = createFakeAuth({ status: "signed-in" });
  const api = createFakeApi({ balances: { usdc: 5n, tokens: { [JUP]: 1_204_500_000n } } });
  const client = createWebApi("http://api.test", auth.getAccessToken, api.fetch);
  const queryClient = createQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <auth.Provider>
      <AppProviders queryClient={queryClient} api={client}>
        {children}
      </AppProviders>
    </auth.Provider>
  );
  const { result } = renderHook(
    () => ({ plain: useBalances(), withToken: useBalances({ mint: JUP }) }),
    { wrapper },
  );
  const held = (query: (typeof result.current)["plain"]) =>
    query.data?.balances.map((balance) => [balance.token.symbol, balance.amountRaw]);

  await waitFor(() => expect(held(result.current.withToken)?.[2]).toEqual(["JUP", "1204500000"]));
  await waitFor(() => expect(held(result.current.plain)).toHaveLength(2));

  api.setBalances({ tokens: { [JUP]: 7n } });
  await queryClient.invalidateQueries({ queryKey: BALANCES_QUERY_KEY });
  await waitFor(() => expect(held(result.current.withToken)?.[2]).toEqual(["JUP", "7"]));
});
