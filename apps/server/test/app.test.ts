import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.ts";
import { startApi, type TestApi } from "./helpers.ts";

describe("API shell", () => {
  let api: TestApi;
  beforeAll(async () => {
    api = await startApi();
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

  it("asks visitors to sign in before revealing which routes exist", async () => {
    expect((await api.call("GET", "/nope")).status).toBe(401);
  });

  it("returns JSON for unknown routes and malformed bodies", async () => {
    const { token } = await api.register();
    expect(await api.call("GET", "/nope", token)).toEqual({ status: 404, body: { error: "Not found" } });
    const bad = await fetch(`${api.url}/api/nope`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{bad",
    });
    expect(bad.status).toBe(400);
  });
});

it("reports 503 when the database is unreachable", async () => {
  const api = await startApi("postgresql://nobody:x@localhost:1/none");
  const res = await fetch(`${api.url}/api/health`);
  expect(res.status).toBe(503);
  await api.stop();
});

it("names missing variables without printing values", () => {
  expect(() => loadConfig({ PORT: "secret-value" })).toThrow(/DATABASE_URL, JWT_SECRET, PORT/);
  expect(() => loadConfig({ PORT: "secret-value" })).not.toThrow(/secret-value/);
});
