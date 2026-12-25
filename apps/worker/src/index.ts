import { createServer } from "node:http";
import { pino } from "pino";
import { createGemini, createRunner, loadAiSettings } from "@mirro/ai";
import { createDb } from "@mirro/db";

// Works on the AI jobs that the API queues in the database. Where no separate worker can run, the
// API does the same with AI_IN_API=true.
const log = pino({ name: "worker" });
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required. See .env.example");
const port = Number(process.env.WORKER_PORT ?? 4100);
const settings = loadAiSettings();
const db = createDb(databaseUrl);

const runner = settings.GEMINI_API_KEY ? createRunner({ db, model: createGemini(settings), settings, log, pollMs: 1000 }) : undefined;
if (!runner) log.warn("GEMINI_API_KEY is not set, so the AI features are off");

const server = createServer(async (req, res) => {
  if (req.url !== "/health") {
    res.writeHead(404).end();
    return;
  }
  try {
    const pending = await db.aiJob.count({ where: { status: "PENDING" } });
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ status: "ok", ai: !!runner, pending }));
  } catch (err) {
    log.error({ err }, "Health check failed");
    res.writeHead(503).end();
  }
});
server.listen(port, () => log.info({ port }, "Worker listening"));

function shutdown() {
  server.close(async () => {
    await runner?.stop();
    await db.$disconnect();
    process.exit(0);
  });
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
