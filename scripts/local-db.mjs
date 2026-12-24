// Ends with an error if a development command would use a database that isn't on this computer.
// Usage: node local-db.mjs [name of the variable with the address]
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const envFile = fileURLToPath(new URL("../.env", import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);
const name = process.argv[2] ?? "DATABASE_URL";
const address = process.env[name];
const host = address && URL.canParse(address) ? new URL(address).hostname : "";
// The host can also stand in the parameters, and then that one counts.
const hosts = [host, ...(address && URL.canParse(address) ? new URL(address).searchParams.getAll("host") : [])];
if (address && !hosts.every((h) => ["localhost", "127.0.0.1", "[::1]"].includes(h))) {
  console.error(`${name} is not a database on this computer, so this was stopped to protect live data. Check .env.`);
  process.exit(1);
}
