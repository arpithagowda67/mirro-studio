import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.ts";
import { startApi, type TestApi } from "./helpers.ts";

describe("website served by the API", () => {
  let api: TestApi;
  let folder: string;
  beforeAll(async () => {
    folder = mkdtempSync(join(tmpdir(), "mirro-web-"));
    mkdirSync(join(folder, "assets"));
    writeFileSync(join(folder, "index.html"), "<title>page</title>");
    writeFileSync(join(folder, "assets", "app-abc.js"), "1");
    api = await startApi(undefined, undefined, undefined, { WEB_DIR: folder });
  });
  afterAll(async () => {
    await api.stop();
    rmSync(folder, { recursive: true });
  });

  it.each(["/", "/boards/123", "/share/a-token", "/apiary"])("opens the page at %s", async (path) => {
    const res = await fetch(api.url + path);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("<title>page</title>");
    expect(res.headers.get("cache-control")).not.toMatch(/immutable/);
  });

  it("lets browsers keep built files, and never answers a missing one with the page", async () => {
    expect((await fetch(`${api.url}/assets/app-abc.js`)).headers.get("cache-control")).toMatch(/immutable/);
    expect((await fetch(`${api.url}/assets/old.js`)).status).toBe(404);
  });

  it("doesn't serve files outside the folder", async () => {
    expect((await fetch(`${api.url}/assets/..%2f..%2fpackage.json`)).status).not.toBe(200);
  });

  it("leaves the API as it was", async () => {
    expect((await api.call("GET", "/health")).body).toEqual({ status: "ok", database: "ok" });
    expect((await api.call("GET", "/nope")).status).toBe(401);
    const { token } = await api.register();
    expect((await api.call("GET", "/nope", token)).status).toBe(404);
  });
});

it("serves no website unless told to", async () => {
  const api = await startApi();
  expect((await fetch(api.url)).status).toBe(404);
  await api.stop();
});

it("uses the address that Render gives, unless another is set", () => {
  const env = { DATABASE_URL: "x", JWT_SECRET: "x".repeat(32), RENDER_EXTERNAL_URL: "https://mirro.test" };
  expect(loadConfig(env).WEB_ORIGIN).toEqual(["https://mirro.test"]);
  expect(loadConfig({ ...env, WEB_ORIGIN: "" }).WEB_ORIGIN).toEqual(["https://mirro.test"]);
  expect(loadConfig({ ...env, WEB_ORIGIN: "https://own.test" }).WEB_ORIGIN).toEqual(["https://own.test"]);
});
