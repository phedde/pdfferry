import { Hono } from "hono";
import { VERSION } from "../version";

// Never touches the container: health checks must not wake (and bill) an instance.
export const health = new Hono<{ Bindings: Env }>().get("/", (c) => c.json({ ok: true, version: VERSION }));
