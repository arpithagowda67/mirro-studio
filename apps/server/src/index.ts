import { pino } from "pino";
import { createDb } from "@mirro/db";
import { loadConfig } from "./config.ts";
import { createApi } from "./server.ts";

const log = pino({ name: "api" });
const config = loadConfig();
const db = createDb(config.DATABASE_URL);

const api = createApi({ config, db, log });
api.server.once("error", (err) => {
  log.fatal({ err }, "API could not start");
  process.exit(1);
});
api.server.listen(config.PORT, () => {
  log.info({ port: config.PORT }, "API listening");
});

// Render's free plan puts an app to sleep after 15 minutes without visitors, and the next one waits half a
// minute or sees an error. Render sets this address itself. The file doesn't need the database, which can sleep.
const { RENDER_EXTERNAL_URL } = process.env;
if (RENDER_EXTERNAL_URL) {
  const visit = () =>
    fetch(`${RENDER_EXTERNAL_URL}/favicon.svg`, { signal: AbortSignal.timeout(30_000) })
      .then((res) => res.body?.cancel())
      .catch((err: unknown) => log.warn({ err }, "Could not visit the app to keep it awake"));
  setInterval(visit, 5 * 60_000).unref();
}

let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  // Render ends the process after 30 seconds. Until then the database could be what doesn't answer.
  setTimeout(() => {
    log.error("Could not stop in time");
    process.exit(1);
  }, 25_000).unref();
  await api.close();
  await db.$disconnect();
  process.exit(0);
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
