import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { act, renderHook } from "@testing-library/react";
import { useInUse } from "./use-in-use";

beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(() => {
  jest.useRealTimers();
});

const after = (ms: number) => act(async () => jest.advanceTimersByTime(ms));

test("ends a minute after the last touch, not after the first", async () => {
  const { result } = renderHook(() => useInUse(60_000));
  expect(result.current.inUse).toBe(true);

  await after(50_000);
  act(() => result.current.touch());
  await after(59_999);
  expect(result.current.inUse).toBe(true);
  await after(1);
  expect(result.current.inUse).toBe(false);
});

test("a touch starts it again", async () => {
  const { result } = renderHook(() => useInUse(60_000));
  await after(60_000);
  expect(result.current.inUse).toBe(false);

  act(() => result.current.touch());
  expect(result.current.inUse).toBe(true);
  await after(60_000);
  expect(result.current.inUse).toBe(false);
});

test("gives the same touch each time, so a screen can list it as an effect's input", async () => {
  const { result } = renderHook(() => useInUse(60_000));
  const first = result.current.touch;
  await after(60_000);
  expect(result.current.touch).toBe(first);
});
