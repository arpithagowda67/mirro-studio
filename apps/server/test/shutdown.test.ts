import { spawnSync } from "node:child_process";
import { Agent, request } from "node:http";
import { connect } from "node:net";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { startApi, testUrl, type TestApi } from "./helpers.ts";
import { boardInDatabase, connected, note, setupBoard } from "./live-helpers.ts";

// Render ends a server by force 30 seconds after asking it to stop.

let api: TestApi;
beforeAll(async () => {
  api = await startApi();
});
afterAll(() => api.stop());
const start = () => startApi(testUrl, undefined, undefined, { ENABLE_EVAL_API: "true" });

/** A client that keeps its connections, like a browser or Render's own proxy. */
function client(server: TestApi, token: string) {
  const agent = new Agent({ keepAlive: true, maxSockets: 10 });
  const call = (method: string, path: string, body?: unknown) =>
    new Promise<{ status: number; body: any; connection?: string }>((resolve, reject) => {
      const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
      const req = request(`${server.url}/api${path}`, { method, agent, headers }, (res) => {
        let text = "";
        res.on("data", (part) => (text += part));
        res.on("end", () => resolve({ status: res.statusCode!, body: JSON.parse(text), connection: res.headers.connection }));
      });
      req.on("error", reject);
      req.end(body === undefined ? undefined : JSON.stringify(body));
    });
  return { call, end: () => agent.destroy() };
}

it("ends soon while people edit and programs never stop asking, and keeps everything it confirmed", async () => {
  const server = await start();
  const t = await setupBoard(server);
  const { call, end } = client(server, t.owner.token);
  const asha = await connected(server, t.boardId, t.editor);
  const confirmed: string[] = [];
  let going = true;
  const programs = Array.from({ length: 10 }, async () => {
    while (going) {
      const answer = await call("POST", `/boards/${t.boardId}/objects`, { type: "sticky" }).catch(() => null);
      if (answer?.status === 201) confirmed.push(answer.body.id);
      else if (answer) expect(answer).toMatchObject({ status: 503, connection: "close" });
      if (answer?.status !== 201) await new Promise((done) => setTimeout(done, 5));
    }
  });
  let made = 0;
  const typing = setInterval(() => asha.edit({ [`asha-${made}`]: note(`asha-${made++}`) }), 5);
  await expect.poll(() => confirmed.length).toBeGreaterThan(30);

  const began = Date.now();
  await server.stop();
  expect(Date.now() - began).toBeLessThan(8_000);
  await asha.isClosed(1012);
  clearInterval(typing);
  going = false;
  await Promise.all(programs);
  end();

  const saved = await boardInDatabase(api, t.boardId);
  expect(confirmed.filter((id) => !saved[id])).toEqual([]);
  expect(Object.keys(saved).filter((id) => /^asha-/.test(id)).length).toBeGreaterThanOrEqual(asha.saved / 2);
  await asha.connect(api);
  await asha.allSaved();
  expect(Object.keys(await boardInDatabase(api, t.boardId)).filter((id) => /^asha-/.test(id))).toHaveLength(made);
});

it("answers a request that has begun, and refuses new ones and new connections", async () => {
  const server = await start();
  const t = await setupBoard(server);
  const { call, end } = client(server, t.owner.token);
  const path = `/boards/${t.boardId}/objects`;
  const open = await call("GET", path); // Leaves a connection open.
  expect(open.status).toBe(200);
  // Saving takes a while.
  let letGo = () => {};
  const waiting = new Promise<void>((resolve) => (letGo = resolve));
  const real = server.db.$transaction.bind(server.db) as (...args: any[]) => Promise<unknown>;
  const saving = vi.spyOn(server.db, "$transaction").mockImplementation((async (...args: any[]) => {
    await waiting;
    return real(...args);
  }) as never);
  const begun = call("POST", path, { type: "sticky" });
  await expect.poll(() => saving.mock.calls.length).toBe(1);

  const stopped = server.stop();
  await expect(fetch(`${server.url}/api/health`)).rejects.toThrow();
  letGo();
  const { status, body, connection } = await begun;
  expect({ status, connection }).toEqual({ status: 201, connection: "close" });
  await stopped;
  end();
  expect(await boardInDatabase(api, t.boardId)).toHaveProperty(body.id);
});

it("doesn't wait forever for a request that never ends, or for a database that doesn't answer", { timeout: 40_000 }, async () => {
  const server = await start();
  const t = await setupBoard(server);
  const asha = await connected(server, t.boardId, t.editor);
  const { port } = new URL(server.url);
  const slow = connect(Number(port), "localhost");
  slow.on("error", () => {});
  slow.write("POST /api/auth/login HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{");
  vi.spyOn(server.db, "$transaction").mockImplementation((() => new Promise(() => {})) as never);
  asha.edit({ n: note("n") });
  await new Promise((done) => setTimeout(done, 200));
  const began = Date.now();
  await server.stop();
  expect(Date.now() - began).toBeLessThan(22_000);
  // It wasn't confirmed, so the browser still has it and sends it to the next server.
  expect(asha.saved).toBe(0);
  await expect.poll(() => asha.closedWith).toBeDefined();
  await asha.connect(api);
  await asha.allSaved();
  expect(await boardInDatabase(api, t.boardId)).toHaveProperty("n");
});

it("development commands refuse a database that isn't on this computer", () => {
  const check = (address: string) =>
    spawnSync(process.execPath, [fileURLToPath(new URL("../../../scripts/local-db.mjs", import.meta.url))], {
      env: { ...process.env, DATABASE_URL: address },
      encoding: "utf8",
    });
  expect(check("postgresql://u:p@localhost:5433/mirro").status).toBe(0);
  for (const address of ["postgresql://u:secret@ep-x.neon.tech/db", "postgresql://u:secret@localhost/db?host=ep-x.neon.tech", "nonsense"]) {
    const { status, stderr } = check(address);
    expect(status).toBe(1);
    expect(stderr).not.toMatch(/secret|neon\.tech/);
  }
});
