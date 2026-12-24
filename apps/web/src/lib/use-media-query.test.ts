import { afterEach, expect, test } from "bun:test";
import { renderHook } from "@testing-library/react";
import { setScreenWidth } from "../test/screen";
import { useMediaQuery } from "./use-media-query";

afterEach(() => setScreenWidth(1024));

test("follows the screen as it changes", () => {
  setScreenWidth(1023);
  const { result } = renderHook(() => useMediaQuery("(min-width: 1024px)"));
  expect(result.current).toBe(false);
  setScreenWidth(1024);
  expect(result.current).toBe(true);
  setScreenWidth(390);
  expect(result.current).toBe(false);
});
