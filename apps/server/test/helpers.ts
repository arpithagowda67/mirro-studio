import { randomUUID } from "node:crypto";
import { setDefaultAutoSelectFamilyAttemptTimeout, type AddressInfo } from "node:net";
import { pino } from "pino";
import type { AiModel } from "@mirro/ai";
import { createDb } from "@mirro/db";
import { loadConfig } from "../src/config.ts";
import type { LiveOptions } from "../src/live/gateway.ts";
import { createApi } from "../src/server.ts";

const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl) throw new Error("TEST_DATABASE_URL is required to run the tests");
export const testUrl: string = databaseUrl;
export const testSecret = "test-secret-that-is-at-least-32-characters";

// Node gives up on "localhost" over IPv6 after 250 ms, which hundreds of new connections at once can
// exceed on a busy computer. The request then fails before it reaches the server.
setDefaultAutoSelectFamilyAttemptTimeout(5_000);

/** Settings for the server under test. The contest's test endpoints are off, as they are by default. */
export type TestEnv = {
  ENABLE_EVAL_API?: string; EVAL_RATE_LIMIT?: string; TRUST_PROXY?: string; WEB_DIR?: string;
  GEMINI_API_KEY?: string; AI_IN_API?: string; AI_USER_HOURLY_LIMIT?: string; AI_DAILY_LIMIT?: string;
  AI_REQUESTS_PER_MINUTE?: string; AI_TIMEOUT_SECONDS?: string;
};

/** Starts the real app on a free port against the test database. */
export async function startApi(url = testUrl, authRateLimit = 10_000, live?: LiveOptions, env: TestEnv = {}, aiModel?: AiModel) {
  const config = loadConfig({ DATABASE_URL: url, JWT_SECRET: testSecret, WEB_ORIGIN: "http://web.test", ...env });
  const db = createDb(url);
  const api = createApi({ config, db, log: pino({ level: "silent" }), authRateLimit, live, aiModel });
  await new Promise<void>((resolve) => api.server.listen(0, resolve));
  const base = `http://localhost:${(api.server.address() as AddressInfo).port}`;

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
    await api.close();
    await db.$disconnect();
  }
  return { url: base, db, call, register, stop };
}

export type TestApi = Awaited<ReturnType<typeof startApi>>;
