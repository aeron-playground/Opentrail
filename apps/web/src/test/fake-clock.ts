import { jest } from "bun:test";
import { act } from "@testing-library/react";

// Kept from before any test swaps the clock: this one still waits for real.
const realImmediate = setImmediate;

/** Moves the fake clock on, one step at a time, and lets requests and React finish in between. */
export async function pass(ms: number, stepMs = 100): Promise<void> {
  for (let left = ms; left >= 0; left -= stepMs) {
    await act(async () => {
      jest.advanceTimersByTime(Math.min(left, stepMs));
      await new Promise<void>((resolve) => realImmediate(resolve));
    });
  }
}
