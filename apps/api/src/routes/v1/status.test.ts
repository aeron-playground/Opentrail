import { describe, expect, test } from "bun:test";
import { createApp } from "../../app";
import { testAppDeps } from "../../testing";

describe("GET /v1/status", () => {
  test.each([true, false])("says without sign-in whether trading is on: %p", async (enabled) => {
    const response = await createApp(testAppDeps({ tradingEnabled: enabled })).request(
      "/v1/status",
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ trading: { enabled } });
  });
});
