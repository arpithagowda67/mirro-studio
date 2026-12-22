import { createServer } from "node:http";
import { pino } from "pino";
import { createDb } from "@mirro/db";

// Phase 1: the process, its database connection and a health check.
// Job processing arrives with the AI features in Phase 7.
const log = pino({ name: "worker" });
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required. See .env.example");
const port = Number(process.env.WORKER_PORT ?? 4100);
const db = createDb(databaseUrl);

const server = createServer(async (req, res) => {
  if (req.url !== "/health") {
    res.writeHead(404).end();
    return;
  }
  try {
    const pending = await db.aiJob.count({ where: { status: "PENDING" } });
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ status: "ok", pending }));
  } catch (err) {
    log.error({ err }, "Health check failed");
    res.writeHead(503).end();
  }
});
server.listen(port, () => log.info({ port }, "Worker listening"));

function shutdown() {
  server.close(async () => {
    await db.$disconnect();
    process.exit(0);
  });
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
