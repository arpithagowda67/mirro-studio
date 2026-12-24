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

let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  await api.close();
  await db.$disconnect();
  process.exit(0);
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
