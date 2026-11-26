import { Hono } from "hono";
import { containerStub } from "./container";
import { handleBatch } from "./consumer";
import { runCleanup } from "./cron";
import { apiError } from "./lib/errors";
import { log } from "./lib/log";
import { health } from "./routes/health";
import { jobs } from "./routes/jobs";
import { session } from "./routes/session";

export { Converter } from "./container";

export const app = new Hono<{ Bindings: Env }>();

app.use("/api/*", async (c, next) => {
  await next();
  c.header("Cache-Control", "no-store");
  if (String(c.env.NOINDEX) === "true") c.header("X-Robots-Tag", "noindex");
});

app.route("/api/health", health);
app.route("/api/session", session);
app.route("/api/jobs", jobs);

app.all("/api/*", (c) => apiError(c, "NOT_FOUND"));

app.onError((err, c) => {
  log({ evt: "unhandled", msg: String(err).slice(0, 200) });
  return apiError(c, "INTERNAL");
});

export default {
  fetch: app.fetch,
  async queue(batch: MessageBatch<{ jobId: string }>, env: Env) {
    await handleBatch(batch, env, (i) => containerStub(env, i));
  },
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(runCleanup(env));
  },
} satisfies ExportedHandler<Env, { jobId: string }>;
