import { pino } from "pino";
import { createDb } from "@mirro/db";
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";

const log = pino({ name: "api" });
const config = loadConfig();
const db = createDb(config.DATABASE_URL);

const server = createApp({ config, db, log }).listen(config.PORT, (err?: Error) => {
  if (err) {
    log.fatal({ err }, "API could not start");
    process.exit(1);
  }
  log.info({ port: config.PORT }, "API listening");
});

function shutdown() {
  server.close(async () => {
    await db.$disconnect();
    process.exit(0);
  });
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
