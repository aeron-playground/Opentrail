import { createRoute, z } from "@hono/zod-openapi";
import { createRouter } from "../../lib/router";

const StatusSchema = z
  .object({
    // One entry per feature, so new ones can be added without breaking clients.
    trading: z.object({
      enabled: z.boolean().openapi({
        description:
          "False while trading is paused: quotes answer `FEATURE_DISABLED`. A trade that was " +
          "already quoted can still be submitted until its quote expires.",
        example: true,
      }),
    }),
  })
  .openapi("Status");

const statusRoute = createRoute({
  method: "get",
  path: "/status",
  tags: ["System"],
  summary: "What is turned on right now",
  description:
    "Says whether trading is on or paused, so an app can tell people before they start a trade.",
  responses: {
    200: {
      description: "What is on and what is paused.",
      content: { "application/json": { schema: StatusSchema } },
    },
  },
});

export type StatusDeps = { tradingEnabled: boolean };

export function statusRoutes({ tradingEnabled }: StatusDeps) {
  return createRouter().openapi(statusRoute, (c) => {
    // A pause must be seen at once, so no cache may keep the answer.
    c.header("Cache-Control", "no-store");
    return c.json({ trading: { enabled: tradingEnabled } }, 200);
  });
}
