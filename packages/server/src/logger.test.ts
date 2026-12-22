import { describe, expect, test } from "bun:test";
import { createLogger } from "./logger";

function capture() {
  const lines: Record<string, unknown>[] = [];
  const logger = createLogger("info", {
    write: (line) => {
      lines.push(JSON.parse(line));
    },
  });
  return { logger, lines };
}

test("writes JSON lines with a level name and an ISO time", () => {
  const { logger, lines } = capture();
  logger.info("hello");
  expect(lines[0]).toMatchObject({ level: "info", msg: "hello" });
  expect(new Date(String(lines[0]?.time)).toISOString()).toBe(String(lines[0]?.time));
});

test("redacts secrets at the top level and one level down", () => {
  const { logger, lines } = capture();
  logger.info(
    {
      authorization: "Bearer top-secret",
      headers: { authorization: "Bearer nested-secret", cookie: "session=cookie-secret" },
      token: "token-secret",
    },
    "request",
  );
  expect(JSON.stringify(lines[0])).not.toMatch(
    /top-secret|nested-secret|cookie-secret|token-secret/,
  );
  expect(lines[0]).toMatchObject({
    authorization: "[redacted]",
    headers: { authorization: "[redacted]", cookie: "[redacted]" },
    token: "[redacted]",
  });
});

test("writes nothing when silent", () => {
  const lines: string[] = [];
  const logger = createLogger("silent", { write: (line) => void lines.push(line) });
  logger.error("not written");
  expect(lines).toEqual([]);
});

describe("errors", () => {
  test("leave out the address a failed request carries, since it may hold a key", () => {
    const { logger, lines } = capture();
    // What Bun throws when a server can't be reached.
    const error = Object.assign(new TypeError("Unable to connect"), {
      code: "ConnectionRefused",
      path: "https://rpc.example/?api-key=made-up-key",
    });
    logger.error({ err: error }, "read failed");
    expect(JSON.stringify(lines[0])).not.toContain("made-up-key");
    expect(lines[0]).toMatchObject({
      msg: "read failed",
      err: {
        type: "TypeError",
        message: "Unable to connect",
        code: "ConnectionRefused",
        stack: expect.stringContaining("logger.test.ts"),
      },
    });
  });

  test("hide a key inside the error's own words", () => {
    const { logger, lines } = capture();
    logger.error({ err: new Error("GET https://rpc.example/v0?api-key=made-up-key&x=1 failed") });
    expect(JSON.stringify(lines[0])).not.toContain("made-up-key");
    expect(lines[0]).toMatchObject({
      err: { message: "GET https://rpc.example/v0?api-key=[redacted]&x=1 failed" },
    });
  });

  test("are written even when their details are frozen", () => {
    const { logger, lines } = capture();
    // What the Solana client throws when a server answers 429.
    const context = Object.freeze({ message: "Too Many Requests", statusCode: 429 });
    logger.error({ err: Object.assign(new Error("HTTP error (429)"), { context }) });
    logger.error({ err: Object.freeze(new Error("frozen itself")) });
    expect(lines).toMatchObject([
      { err: { message: "HTTP error (429)" } },
      { err: { message: "frozen itself" } },
    ]);
  });

  test("keep their causes, and stop at a loop", () => {
    const { logger, lines } = capture();
    const inner = new Error("the database said no");
    logger.error({ err: new Error("saving failed", { cause: inner }) });
    inner.cause = inner;
    logger.error({ err: inner });
    expect(lines[0]).toMatchObject({
      err: { message: "saving failed", cause: { message: "the database said no" } },
    });
    expect(lines).toHaveLength(2);
  });

  test("keep every error of a group", () => {
    const { logger, lines } = capture();
    logger.error({ err: new AggregateError([new Error("first"), new Error("second")], "both") });
    expect(lines[0]).toMatchObject({
      err: { message: "both", errors: [{ message: "first" }, { message: "second" }] },
    });
  });

  test("pass through when what was thrown isn't an error", () => {
    const { logger, lines } = capture();
    logger.error({ err: "just words" });
    expect(lines[0]).toMatchObject({ err: "just words" });
  });
});
