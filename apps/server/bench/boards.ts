import { Agent, request } from "node:http";
import { performance } from "node:perf_hooks";
import * as Y from "yjs";
import { importObjects, writeChanges, type CanvasObject } from "@mirro/board";
import { startApi, testUrl, type TestApi } from "../test/helpers.ts";
import { openTab } from "../test/live-helpers.ts";

// Measures boards of different sizes against the test database: npm run bench -w @mirro/server
// Not a test, because the results depend on the computer.

const SIZES = process.env.SIZES?.split(",").map(Number) ?? [100, 2_000, 10_000];
/** Each object is also moved this often on average, one saved update each time. */
const MOVES = Number(process.env.MOVES ?? 1);

const agent = new Agent({ keepAlive: true, maxSockets: 50 });
function call(api: TestApi, method: string, path: string, token: string, body?: object) {
  return new Promise<{ status: number; body: any }>((resolve, reject) => {
    const url = new URL(`${api.url}/api${path}`);
    const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
    const sent = request({ host: url.hostname, port: url.port, path: url.pathname, method, agent, headers }, (res) => {
      let text = "";
      res.on("data", (part) => (text += part));
      res.on("end", () => resolve({ status: res.statusCode!, body: JSON.parse(text) }));
    });
    sent.on("error", reject);
    sent.end(body && JSON.stringify(body));
  });
}
async function timed(work: () => Promise<unknown>) {
  const start = performance.now();
  await work();
  return performance.now() - start;
}
const start = () => startApi(testUrl, undefined, undefined, { ENABLE_EVAL_API: "true" });

/** A board as people leave it behind: one saved update for every edit. */
async function board(api: TestApi, size: number) {
  const session = (await api.call("POST", "/eval/session")).body;
  const boardId = session.board_id as string;
  const { user } = (await api.call("GET", "/me", session.editor_token)).body;
  const doc = new Y.Doc();
  const updates: Uint8Array[] = [];
  doc.on("update", (update) => updates.push(update));
  const objects = Array.from({ length: size }, (_, i): CanvasObject => ({
    id: crypto.randomUUID(), type: "sticky", x: (i % 100) * 220, y: Math.floor(i / 100) * 220, w: 200, h: 200, z: i + 1, text: `Note ${i}`, color: "yellow",
  }));
  for (const object of objects) importObjects(doc, [object]);
  for (let i = 0; i < size * MOVES; i++) writeChanges(doc, { [objects[i % size]!.id]: { x: i, y: i } });
  await api.db.boardSession.create({ data: { boardId, session: String(doc.clientID), userId: user.id } });
  for (let i = 0; i < updates.length; i += 1000) {
    await api.db.boardUpdate.createMany({ data: updates.slice(i, i + 1000).map((data) => ({ boardId, data: new Uint8Array(data) })) });
  }
  return { boardId, rows: updates.length, token: session.editor_token as string };
}

const results: Record<string, string | number>[] = [];
for (const size of SIZES) {
  let api = await start();
  const { boardId, rows, token } = await board(api, size);
  const path = `/boards/${boardId}/objects`;
  const result: Record<string, string | number> = { objects: size, "saved updates": rows };
  const load = async () => {
    // A new server has nothing in memory.
    await api.stop();
    api = await start();
    await api.call("GET", "/me", token);
    return Math.round(await timed(() => openTab(boardId, token).connect(api)));
  };
  result["first load ms"] = await load();
  result["later load ms"] = await load();
  await call(api, "GET", path, token);
  const add = async (count: number) => {
    const answers = await Promise.all(Array.from({ length: count }, () => call(api, "POST", path, token, { type: "sticky", text: "new" })));
    if (answers.some(({ status }) => status !== 201)) throw new Error("A creation failed");
  };
  result["one creation ms"] = +((await timed(async () => { for (let i = 0; i < 40; i++) await add(1); })) / 40).toFixed(1);
  result["1,500 at once ms"] = Math.round(await timed(() => add(1500)));
  const { body } = await call(api, "GET", path, token);
  if (body.objects.length !== size + 1540) throw new Error("Objects are missing");
  await api.stop();
  results.push(result);
}
console.table(results);
process.exit();
