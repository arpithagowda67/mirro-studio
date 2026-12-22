import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { pino } from "pino";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type PrismaClient } from "@mirro/db";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";

const testUrl = process.env.TEST_DATABASE_URL;
if (!testUrl) throw new Error("TEST_DATABASE_URL is required to run the tests");

async function start(databaseUrl: string) {
  const config = loadConfig({ DATABASE_URL: databaseUrl, WEB_ORIGIN: "http://web.test" });
  const db: PrismaClient = createDb(databaseUrl);
  const app = createApp({ config, db, log: pino({ level: "silent" }) });
  const server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const url = `http://localhost:${(server.address() as AddressInfo).port}`;
  const stop = async () => {
    await new Promise((resolve) => server.close(resolve));
    await db.$disconnect();
  };
  return { url, stop };
}

describe("API shell", () => {
  let api: Awaited<ReturnType<typeof start>>;
  beforeAll(async () => {
    api = await start(testUrl);
  });
  afterAll(() => api.stop());

  it("reports a healthy database", async () => {
    const res = await fetch(`${api.url}/api/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok", database: "ok" });
  });

  it("allows only the configured web origin", async () => {
    const allowed = await fetch(`${api.url}/api/health`, { headers: { Origin: "http://web.test" } });
    const other = await fetch(`${api.url}/api/health`, { headers: { Origin: "http://evil.test" } });
    expect(allowed.headers.get("access-control-allow-origin")).toBe("http://web.test");
    expect(other.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("returns JSON for unknown routes and malformed bodies", async () => {
    const missing = await fetch(`${api.url}/api/nope`);
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: "Not found" });
    const bad = await fetch(`${api.url}/api/nope`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{bad",
    });
    expect(bad.status).toBe(400);
  });
});

it("reports 503 when the database is unreachable", async () => {
  const api = await start("postgresql://nobody:x@localhost:1/none");
  const res = await fetch(`${api.url}/api/health`);
  expect(res.status).toBe(503);
  await api.stop();
});

it("names missing variables without printing values", () => {
  expect(() => loadConfig({ PORT: "secret-value" })).toThrow(/DATABASE_URL, PORT/);
  expect(() => loadConfig({ PORT: "secret-value" })).not.toThrow(/secret-value/);
});
