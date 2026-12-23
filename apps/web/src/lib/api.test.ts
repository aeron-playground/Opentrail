import { describe, expect, jest, test } from "bun:test";
import { ApiError, createWebApi, isApiError, unwrap } from "./api";

function recordingFetch(response: () => Response) {
  const requests: Request[] = [];
  return {
    requests,
    fetch: async (request: Request) => {
      requests.push(request);
      return response();
    },
  };
}

const health = () => Response.json({ status: "ok", checks: { database: "ok" } });

describe("createWebApi", () => {
  test("sends the access token when there is one", async () => {
    const recorder = recordingFetch(health);
    const api = createWebApi("http://api.test", async () => "token-123", recorder.fetch);
    await api.GET("/v1/health");
    expect(recorder.requests[0]?.headers.get("authorization")).toBe("Bearer token-123");
  });

  test("sends no Authorization header when nobody is signed in", async () => {
    const recorder = recordingFetch(health);
    const api = createWebApi("http://api.test", async () => null, recorder.fetch);
    await api.GET("/v1/health");
    expect(recorder.requests[0]?.headers.get("authorization")).toBeNull();
  });

  test("gives up when the access token never comes", async () => {
    jest.useFakeTimers();
    try {
      const recorder = recordingFetch(health);
      const api = createWebApi("http://api.test", () => new Promise(() => {}), recorder.fetch);
      const answer = api.GET("/v1/health").then(
        () => "answered",
        (error: Error) => error.message,
      );
      await new Promise<void>((resolve) => setImmediate(resolve));
      jest.advanceTimersByTime(20_000);
      const outcome = await Promise.race([
        answer,
        new Promise<string>((resolve) => setImmediate(() => resolve("still waiting"))),
      ]);
      expect(outcome).toBe("The API didn't answer in time.");
      expect(recorder.requests).toHaveLength(0);
    } finally {
      jest.useRealTimers();
    }
  });

  test("gives up on a request that hangs, and cancels it", async () => {
    jest.useFakeTimers();
    try {
      let signal: AbortSignal | null | undefined;
      const api = createWebApi(
        "http://api.test",
        async () => null,
        (_, init) => {
          signal = init?.signal;
          return new Promise(() => {});
        },
      );
      const answer = api.GET("/v1/health").then(
        () => "answered",
        (error: Error) => error.message,
      );
      // Lets the request leave before the clock moves.
      await new Promise<void>((resolve) => setImmediate(resolve));
      jest.advanceTimersByTime(19_999);
      expect(signal?.aborted).toBe(false);
      jest.advanceTimersByTime(1);
      expect(signal?.aborted).toBe(true);
      expect(await answer).toBe("The API didn't answer in time.");
    } finally {
      jest.useRealTimers();
    }
  });
});

describe("unwrap", () => {
  test("gives the data of a success", async () => {
    const api = createWebApi(
      "http://api.test",
      async () => null,
      async () => health(),
    );
    expect(unwrap(await api.GET("/v1/health")).status).toBe("ok");
  });

  test("turns the shared error shape into an ApiError", async () => {
    const body = {
      error: {
        code: "WALLET_NOT_READY",
        message: "Your wallet is still being set up.",
        requestId: "r",
      },
    };
    const api = createWebApi(
      "http://api.test",
      async () => "t",
      async () => Response.json(body, { status: 409 }),
    );
    const error = await Promise.resolve()
      .then(async () => unwrap(await api.GET("/v1/me")))
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 409, code: "WALLET_NOT_READY" });
    expect(isApiError(error, "WALLET_NOT_READY")).toBe(true);
    expect(isApiError(error, "UNAUTHORIZED")).toBe(false);
  });

  test("uses UNKNOWN for an answer without the shared shape", () => {
    const response = new Response("Bad gateway", { status: 502 });
    expect(() => unwrap({ response })).toThrow(ApiError);
    try {
      unwrap({ response });
    } catch (error) {
      expect(error).toMatchObject({ status: 502, code: "UNKNOWN" });
    }
  });
});
