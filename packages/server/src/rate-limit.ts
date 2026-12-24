// Runs tasks one after another, each starting at least `gapMs` after the previous one started.
// Outside APIs limit how often we may call them (Jupiter's free plan: one request a second), so
// each app sends every call to such an API through one of these.
export type RateLimit = <T>(task: () => Promise<T>, options?: RateLimitOptions) => Promise<T>;

export type RateLimitOptions = {
  /** The longest this task may wait for its turn. Without it, it waits as long as it takes. */
  maxWaitMs?: number;
};

/** The task would have waited longer than it may, so it never ran. */
export class RateLimitFullError extends Error {
  constructor() {
    super("Too many tasks are waiting for their turn.");
    this.name = "RateLimitFullError";
  }
}

export function createRateLimit(
  gapMs: number,
  {
    now = Date.now,
    sleep = Bun.sleep,
  }: { now?: () => number; sleep?: (ms: number) => Promise<unknown> } = {},
): RateLimit {
  let queue: Promise<unknown> = Promise.resolve();
  let lastStart = Number.NEGATIVE_INFINITY;
  let waiting = 0;
  const untilNextStart = () => Math.max(lastStart + gapMs - now(), 0);
  return async (task, { maxWaitMs = Number.POSITIVE_INFINITY } = {}) => {
    const asked = now();
    if (untilNextStart() + waiting * gapMs > maxWaitMs) {
      throw new RateLimitFullError();
    }
    waiting += 1;
    const run = queue.then(async () => {
      const wait = untilNextStart();
      // Slow tasks before this one can use up its time, which nobody knew when it joined.
      const tooLate = now() - asked + wait > maxWaitMs;
      if (!tooLate && wait > 0) {
        await sleep(wait);
      }
      waiting -= 1;
      if (tooLate) {
        throw new RateLimitFullError();
      }
      lastStart = now();
      return task();
    });
    // A failed task still frees the queue for the next one.
    queue = run.catch(() => {});
    return run;
  };
}
