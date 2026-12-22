import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { pino } from "pino";
import { createDb } from "@mirro/db";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";

const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl) throw new Error("TEST_DATABASE_URL is required to run the tests");
export const testUrl: string = databaseUrl;
export const testSecret = "test-secret-that-is-at-least-32-characters";

/** Starts the real app on a free port against the test database. */
export async function startApi(url = testUrl, authRateLimit = 10_000) {
  const config = loadConfig({ DATABASE_URL: url, JWT_SECRET: testSecret, WEB_ORIGIN: "http://web.test" });
  const db = createDb(url);
  const app = createApp({ config, db, log: pino({ level: "silent" }), authRateLimit });
  const server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const base = `http://localhost:${(server.address() as AddressInfo).port}`;

  /** Sends JSON as an optional signed-in user and returns the status and parsed body. */
  async function call(method: string, path: string, token?: string, body?: unknown) {
    const res = await fetch(`${base}/api${path}`, {
      method,
      headers: {
        ...(token && { Authorization: `Bearer ${token}` }),
        ...(body !== undefined && { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const raw = await res.text();
    return { status: res.status, body: (raw ? JSON.parse(raw) : undefined) as any };
  }

  /** Registers a user with a unique email, so tests never collide. */
  async function register(name = "Test User") {
    const email = `${randomUUID()}@example.test`;
    const res = await call("POST", "/auth/register", undefined, { name, email, password: "correct horse" });
    if (res.status !== 201) throw new Error(`Registration failed: ${JSON.stringify(res.body)}`);
    return { id: res.body.user.id as string, token: res.body.token as string, email };
  }

  async function stop() {
    await new Promise((resolve) => server.close(resolve));
    await db.$disconnect();
  }
  return { url: base, db, call, register, stop };
}

export type TestApi = Awaited<ReturnType<typeof startApi>>;
