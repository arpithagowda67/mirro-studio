// Starts or stops the project-only PostgreSQL server in .pgdata (port 5433).
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const bin = process.env.PG_BIN ?? "C:/Program Files/PostgreSQL/18/bin";
const pgCtl = path.join(bin, "pg_ctl");
const data = path.join(root, ".pgdata");
const action = process.argv[2];

const run = (...args) => spawnSync(pgCtl, ["-D", data, ...args], { stdio: "ignore" }).status;
const running = run("status") === 0;

if (action === "start") {
  if (!running && run("-l", path.join(data, "server.log"), "-w", "start") !== 0) {
    console.error("Database failed to start. See .pgdata/server.log");
    process.exit(1);
  }
  console.log("Database running on port 5433");
} else if (action === "stop") {
  if (running && run("-m", "fast", "-w", "stop") !== 0) process.exit(1);
  console.log("Database stopped");
} else {
  console.error("Usage: node scripts/db.mjs start|stop");
  process.exit(1);
}
