import { act } from "@testing-library/react";

type HappyWindow = { happyDOM: { setViewport: (size: { width: number; height: number }) => void } };

/** Resizes the test page, as turning a tablet does. */
export function setScreenWidth(width: number): void {
  act(() => (window as unknown as HappyWindow).happyDOM.setViewport({ width, height: 800 }));
}
