import { Hono } from "hono";
import { health } from "./routes/health";

export { Converter } from "./container";

const app = new Hono<{ Bindings: Env }>();

app.use("/api/*", async (c, next) => {
  await next();
  c.header("Cache-Control", "no-store");
});

app.route("/api/health", health);

app.all("/api/*", (c) => c.json({ code: "NOT_FOUND" }, 404));

export default {
  fetch: app.fetch,
  async queue(_batch: MessageBatch<{ jobId: string }>, _env: Env, _ctx: ExecutionContext) {
    // Implemented in P2 (consumer.ts).
  },
  async scheduled(_controller: ScheduledController, _env: Env, _ctx: ExecutionContext) {
    // Implemented in P2 (cron.ts).
  },
} satisfies ExportedHandler<Env, { jobId: string }>;
