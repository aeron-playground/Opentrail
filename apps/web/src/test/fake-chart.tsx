import { mock } from "bun:test";
import type { ChartDirection, ChartPoint } from "../features/tokens/price-chart";

type Drawing = { points: readonly ChartPoint[]; direction: ChartDirection; intraday: boolean };

/** What the chart was asked to draw. The real one needs a canvas, which the test page lacks. */
export const drawings: Drawing[] = [];

// One stand-in for every test file: the page keeps the first chart it loads.
mock.module("../features/tokens/price-chart", () => ({
  PriceChart: (props: Drawing) => {
    drawings.push(props);
    return <div data-testid="chart" />;
  },
}));
