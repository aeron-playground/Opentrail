import { describe, expect, test } from "bun:test";
import { createRateLimit, RateLimitFullError } from "./rate-limit";

// A clock that only moves when the test sleeps.
function fakeClock() {
  let time = 1_000;
  const sleeps: number[] = [];
  return {
    now: () => time,
    sleep: async (ms: number) => {
      sleeps.push(ms);
      time += ms;
    },
    advance: (ms: number) => {
      time += ms;
    },
    sleeps,
  };
}

describe("createRateLimit", () => {
  test("runs the first task at once, and spaces the next ones by the gap", async () => {
    const clock = fakeClock();
    const limit = createRateLimit(1_000, clock);
    const starts: number[] = [];
    const task = async () => {
      starts.push(clock.now());
    };

    await Promise.all([limit(task), limit(task), limit(task)]);

    expect(starts).toEqual([1_000, 2_000, 3_000]);
    expect(clock.sleeps).toEqual([1_000, 1_000]);
  });

  test("doesn't wait when the gap has already passed", async () => {
    const clock = fakeClock();
    const limit = createRateLimit(1_000, clock);
    await limit(async () => {});
    clock.advance(5_000);

    await limit(async () => {});

    expect(clock.sleeps).toEqual([]);
  });

  test("passes each task's answer and error back to its own caller", async () => {
    const limit = createRateLimit(0, fakeClock());
    const failing = limit(async () => {
      throw new Error("Jupiter answered 429");
    });
    const working = limit(async () => "prices");

    await expect(failing).rejects.toThrow("Jupiter answered 429");
    expect(await working).toBe("prices");
  });

  describe("a task with a longest wait", () => {
    const patient = { maxWaitMs: 2_000 };
    // "waiting" instead of hanging the test, for a task that should have been refused at once.
    const outcome = (task: Promise<unknown>) =>
      Promise.race([
        task.then(
          () => "ran",
          (error: unknown) => (error instanceof RateLimitFullError ? "refused" : error),
        ),
        Bun.sleep(20).then(() => "waiting"),
      ]);

    test("is refused at once when its turn is further away", async () => {
      const clock = fakeClock();
      const limit = createRateLimit(1_000, clock);
      const starts: number[] = [];
      const task = async () => {
        starts.push(clock.now());
      };

      const outcomes = [1, 2, 3, 4].map(() => outcome(limit(task, patient)));
      expect(await Promise.all(outcomes)).toEqual(["ran", "ran", "ran", "refused"]);
      expect(starts).toEqual([1_000, 2_000, 3_000]);
    });

    test("leaves its place free when it's refused", async () => {
      const clock = fakeClock();
      const limit = createRateLimit(1_000, clock);
      const first = limit(async () => {});
      expect(await outcome(limit(async () => {}, { maxWaitMs: 0 }))).toBe("refused");
      await first;
      clock.advance(1_000);
      expect(await outcome(limit(async () => {}, { maxWaitMs: 0 }))).toBe("ran");
    });

    test("counts the task that is next in line, too", async () => {
      const pause = Promise.withResolvers<void>();
      const limit = createRateLimit(1_000, { now: () => 1_000, sleep: () => pause.promise });
      await limit(async () => {});
      const next = limit(async () => {});
      await Bun.sleep(1);

      // It would start 2 seconds from now: 1 for the next in line, and 1 more after it.
      expect(await outcome(limit(async () => {}, { maxWaitMs: 1_500 }))).toBe("refused");
      pause.resolve();
      expect(await outcome(next)).toBe("ran");
    });

    // The one before it took longer than the gap, which nobody could know when it joined.
    test("is refused when its turn comes too late, and never runs", async () => {
      const clock = fakeClock();
      const limit = createRateLimit(1_000, clock);
      const slow = limit(async () => clock.advance(5_000));
      let ran = false;
      const late = limit(async () => {
        ran = true;
      }, patient);

      expect(await outcome(late)).toBe("refused");
      await slow;
      expect(ran).toBe(false);
      expect(await outcome(limit(async () => {}))).toBe("ran");
    });

    test("doesn't hurry the tasks that have none", async () => {
      const limit = createRateLimit(1_000, fakeClock());
      const outcomes = [1, 2, 3, 4, 5].map(() => outcome(limit(async () => {})));
      expect(await Promise.all(outcomes)).toEqual(["ran", "ran", "ran", "ran", "ran"]);
    });
  });
});
