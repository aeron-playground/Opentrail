import {
  type DestinationStream,
  type LevelWithSilent,
  type Logger,
  pino,
  stdTimeFunctions,
} from "pino";

export type { Logger };

export const LOG_LEVELS = [
  "fatal",
  "error",
  "warn",
  "info",
  "debug",
  "trace",
  "silent",
] as const satisfies readonly LevelWithSilent[];

// Nothing logs these on purpose. Redaction is the safety net for the day one slips in.
const SECRET_KEYS = ["authorization", "cookie", "token", "password", "secret"];

// A key in a web address, such as ?api-key=… on a Solana server's. It ends before a JSON quote or \.
const KEY_IN_URL = /([?&][\w-]*(?:key|token|secret)=)[^&\s"'`\\]+/gi;
// Causes can point back at each other.
const MAX_CAUSES = 5;

/**
 * The parts of an error that are safe to write. Pino's own version copies every field, and a
 * failed request carries its address, key included. It also throws on an error with frozen parts.
 */
function safeError(error: unknown, depth = 0): unknown {
  if (!(error instanceof Error)) {
    return error;
  }
  const { code } = error as { code?: unknown };
  const next = (inner: unknown) => safeError(inner, depth + 1);
  return {
    type: error.name,
    message: error.message,
    stack: error.stack,
    ...(typeof code === "string" || typeof code === "number" ? { code } : {}),
    ...(error.cause !== undefined && depth < MAX_CAUSES ? { cause: next(error.cause) } : {}),
    ...(error instanceof AggregateError && depth < MAX_CAUSES
      ? { errors: error.errors.map(next) }
      : {}),
  };
}

export function createLogger(level: LevelWithSilent, destination?: DestinationStream): Logger {
  return pino(
    {
      level,
      timestamp: stdTimeFunctions.isoTime,
      // Log platforms read level names; pino writes numbers by default.
      formatters: { level: (label) => ({ level: label }) },
      serializers: { err: (error: unknown) => safeError(error) },
      redact: {
        paths: SECRET_KEYS.flatMap((key) => [key, `*.${key}`]),
        censor: "[redacted]",
      },
      // On the finished line, so it covers every field, and the message pino copies from an error.
      hooks: { streamWrite: (line) => line.replace(KEY_IN_URL, "$1[redacted]") },
    },
    destination,
  );
}
