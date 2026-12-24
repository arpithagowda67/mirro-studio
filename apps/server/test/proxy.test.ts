import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.ts";
import { startApi, testUrl, type TestEnv } from "./helpers.ts";

// Which visitor a request counts for. The tests connect directly, so they play the nearest proxy.

const LIMIT = 2;
type Route = "eval/session" | "auth/login";
const ROUTES: Route[] = ["eval/session", "auth/login"];

/** Sends one request per entry, each with that X-Forwarded-For, and tells which the rate limit let through. */
async function allowed(route: Route, TRUST_PROXY: string | undefined, forwarded: (string | undefined)[]) {
  const env: TestEnv = { ENABLE_EVAL_API: "true", EVAL_RATE_LIMIT: String(LIMIT), TRUST_PROXY };
  const api = await startApi(testUrl, LIMIT, undefined, env);
  const results: boolean[] = [];
  for (const addresses of forwarded) {
    const res = await fetch(`${api.url}/api/${route}`, {
      method: "POST",
      body: JSON.stringify({ email: "nobody@example.test", password: "wrong password" }),
      headers: { "Content-Type": "application/json", ...(addresses && { "X-Forwarded-For": addresses }) },
    });
    expect([route === "auth/login" ? 401 : 201, 429]).toContain(res.status);
    results.push(res.status !== 429);
  }
  await api.stop();
  return results;
}

describe.each(ROUTES)("the rate limit of %s", (route) => {
  it("counts direct requests by their connection", async () => {
    expect(await allowed(route, undefined, [undefined, undefined, undefined])).toEqual([true, true, false]);
  });

  it.each([undefined, "", "0"])("ignores X-Forwarded-For when TRUST_PROXY is %j", async (setting) => {
    expect(await allowed(route, setting, ["198.51.100.1", "198.51.100.2", "198.51.100.3"])).toEqual([true, true, false]);
  });

  it("behind one proxy, counts each visitor separately", async () => {
    const [a, b] = ["198.51.100.1", "198.51.100.2"];
    expect(await allowed(route, "1", [a, a, a, b, b, b])).toEqual([true, true, false, true, true, false]);
  });

  it("behind one proxy, an address that the visitor made up doesn't help", async () => {
    // The proxy adds the real address at the end.
    const real = "198.51.100.1";
    expect(await allowed(route, "1", [`203.0.113.1, ${real}`, `203.0.113.2, ${real}`, `203.0.113.3, 10.0.0.1, ${real}`])).toEqual([true, true, false]);
  });

  it("behind two proxies, believes exactly two", async () => {
    const [a, b, inner] = ["198.51.100.1", "198.51.100.2", "10.0.0.9"];
    expect(await allowed(route, "2", [`${a}, ${inner}`, `203.0.113.1, ${a}, ${inner}`, `203.0.113.2, ${a}, ${inner}`, `${b}, ${inner}`]))
      .toEqual([true, true, false, true]);
  });

  it("with one proxy too few in the setting, visitors share a limit but can't get around it", async () => {
    const inner = "10.0.0.9";
    expect(await allowed(route, "1", [`198.51.100.1, ${inner}`, `198.51.100.2, ${inner}`, `198.51.100.3, ${inner}`])).toEqual([true, true, false]);
  });
});

it("accepts only a small number as TRUST_PROXY", () => {
  const load = (TRUST_PROXY?: string) => loadConfig({ DATABASE_URL: "x", JWT_SECRET: "x".repeat(32), TRUST_PROXY }).TRUST_PROXY;
  expect([load(), load(""), load(" "), load("0"), load("1"), load("3")]).toEqual([0, 0, 0, 0, 1, 3]);
  for (const wrong of ["true", "false", "all", "*", "-1", "1.5", "10", "1e1", "0x1", "loopback", "10.0.0.0/8", "0.0.0.0/0"]) {
    expect(() => load(wrong), wrong).toThrow("TRUST_PROXY");
  }
});
