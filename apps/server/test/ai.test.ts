import { pino } from "pino";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { AiError, createRunner, loadAiSettings, type AiRequest } from "@mirro/ai";
import { startApi, type TestApi } from "./helpers.ts";
import { boardInDatabase, note, openTab, setupBoard } from "./live-helpers.ts";

// Gemini is always replaced here. The daily limit counts all requests in the database, also those of
// other test files, so it is only low where it is tested.
const KEY = "not-a-real-key-for-tests";
let model: (request: AiRequest) => Promise<string>;
let asked: AiRequest[];
const env = { GEMINI_API_KEY: KEY, AI_IN_API: "true", AI_DAILY_LIMIT: "100000", AI_REQUESTS_PER_MINUTE: "1000", AI_USER_HOURLY_LIMIT: "4" };
const answering = (request: AiRequest) => (asked.push(request), model(request));
const start = (extra = {}) => startApi(undefined, undefined, undefined, { ...env, ...extra }, answering);

const GROUPS = JSON.stringify({ groups: [{ title: "Theme", refs: ["n1", "n2"] }] });
const DIAGRAM = { type: "DIAGRAM", prompt: "URL shortener" };

let api: TestApi;
beforeAll(async () => void (api = await start()));
afterAll(() => api.stop());
beforeEach(() => {
  asked = [];
  model = async () => GROUPS;
});

/** A board with two notes, `a` and `b`. */
async function setup(on = api) {
  const board = await setupBoard(on);
  const tab = openTab(board.boardId, board.editor.token);
  await tab.connect(on);
  tab.edit({ a: note("a", { text: "Login fails" }), b: note("b", { text: "Slow page", x: 300 }) });
  await tab.allSaved();
  const path = `/boards/${board.boardId}/ai/jobs`;
  const ask = (user: { token: string }, body: unknown = { type: "CLUSTER", noteIds: ["a", "b"] }) => on.call("POST", path, user.token, body);
  const job = async (id: string) => (await on.call("GET", `${path}/${id}`, board.viewer.token)).body.job;
  const finished = async (id: string) => {
    await expect.poll(async () => (await job(id)).status).toMatch(/COMPLETED|FAILED/);
    return job(id);
  };
  return { ...board, path, ask, job, finished };
}

it("queues a job, reports its progress and stores a proposal without touching the board", async () => {
  const { ask, job, finished, editor, boardId } = await setup();
  let answer = (_: string) => {};
  model = () => new Promise((resolve) => (answer = resolve));
  const before = await boardInDatabase(api, boardId);
  const res = await ask(editor);
  expect(res).toMatchObject({ status: 202, body: { job: { type: "CLUSTER", mine: true, result: null } } });
  await expect.poll(() => job(res.body.job.id)).toMatchObject({ status: "PROCESSING", progress: 20 });
  answer(GROUPS);
  const done = await finished(res.body.job.id);
  expect(done).toMatchObject({ status: "COMPLETED", progress: 100, error: null, mine: false, result: { groups: [{ title: "Theme" }] } });
  expect(done).not.toHaveProperty("input");
  expect(await boardInDatabase(api, boardId)).toEqual(before);
});

it("respects roles for asking and reading", async () => {
  const { ask, finished, path, owner, commenter, viewer, outsider } = await setup();
  model = async () => JSON.stringify({ summary: "S", themes: [], decisions: [], actions: [] });
  expect((await ask(outsider)).status).toBe(404);
  expect((await api.call("GET", path, outsider.token)).status).toBe(404);
  expect((await api.call("GET", path)).status).toBe(401);
  expect((await api.call("POST", path, undefined, DIAGRAM)).status).toBe(401);
  for (const body of [undefined, DIAGRAM, { type: "SUMMARY" }]) expect((await ask(viewer, body)).status).toBe(403);
  for (const body of [undefined, DIAGRAM]) expect((await ask(commenter, body)).status).toBe(403);
  expect(asked).toHaveLength(0);
  const { status, body } = await ask(commenter, { type: "SUMMARY" });
  expect(status).toBe(202);
  expect((await finished(body.job.id)).status).toBe("COMPLETED");
  expect((await api.call("GET", path, viewer.token)).body.jobs).toHaveLength(1);
  // A job can't be read through another board.
  const other = await setupBoard(api);
  expect((await api.call("GET", `/boards/${other.boardId}/ai/jobs/${body.job.id}`, other.owner.token)).status).toBe(404);
  void owner;
});

it("refuses requests with nothing to work on, without asking Gemini or counting them", async () => {
  const { owner, boardId } = await setupBoard(api);
  const tab = openTab(boardId, owner.token);
  await tab.connect(api);
  const ask = (body: unknown) => api.call("POST", `/boards/${boardId}/ai/jobs`, owner.token, body);
  expect(await ask({ type: "SUMMARY" })).toMatchObject({ status: 400, body: { error: expect.stringMatching(/no text on this board/) } });
  expect(await ask({ type: "CLUSTER", noteIds: ["x", "y"] })).toMatchObject({ status: 400, body: { error: expect.stringMatching(/at least two/) } });
  for (const body of [{}, { type: "POEM" }, { type: "DIAGRAM", prompt: " " }, { type: "DIAGRAM", prompt: "x".repeat(2001) }, { type: "CLUSTER", noteIds: Array(101).fill("a") }]) {
    expect((await ask(body)).status).toBe(400);
  }
  expect(asked).toHaveLength(0);
  expect(await api.db.aiUsage.count({ where: { userId: owner.id } })).toBe(0);
  // Whoever has the board open stays connected.
  expect(tab.closedWith).toBeUndefined();
});

it("answers a repeated click with the same job, and refuses a second one meanwhile", async () => {
  const { ask, finished, editor } = await setup();
  let answer = (_: string) => {};
  model = () => new Promise((resolve) => (answer = resolve));
  const results = await Promise.all([ask(editor), ask(editor), ask(editor, { type: "CLUSTER", noteIds: ["b", "a"] })]);
  expect(results.map((r) => r.status).sort()).toEqual([200, 200, 202]);
  expect(new Set(results.map((r) => r.body.job.id)).size).toBe(1);
  expect((await ask(editor, DIAGRAM)).status).toBe(409);
  await expect.poll(() => asked.length).toBe(1);
  answer(GROUPS);
  await finished(results[0]!.body.job.id);
  expect(asked).toHaveLength(1);
});

it.each([
  ["an answer that isn't JSON", async () => "Sure! Here you go", /Nothing was changed/],
  ["a used-up quota", async () => { throw new AiError("http 429", "The free AI quota is used up for now."); }, /free AI quota/],
  ["an unknown failure", async () => { throw new Error(`secret ${KEY}`); }, /^Something went wrong/],
])("reports %s, asks only once and changes nothing", async (_name, answer, message) => {
  const { ask, finished, editor, boardId } = await setup();
  model = answer;
  const before = await boardInDatabase(api, boardId);
  const job = await finished((await ask(editor)).body.job.id);
  expect(job).toMatchObject({ status: "FAILED", result: null, error: expect.stringMatching(message) });
  expect(JSON.stringify(job)).not.toContain(KEY);
  expect(asked).toHaveLength(1);
  expect(await boardInDatabase(api, boardId)).toEqual(before);
});

it("limits how often one person may ask, even at the same moment and after deleting the board", async () => {
  const boards = [];
  const first = await setup();
  for (let i = 0; i < 6; i++) {
    const { body } = await api.call("POST", `/workspaces/${first.workspaceId}/boards`, first.owner.token, { title: "B" });
    boards.push(body.board.id as string);
  }
  const ask = (id: string) => api.call("POST", `/boards/${id}/ai/jobs`, first.owner.token, DIAGRAM);
  const results = await Promise.all(boards.map(ask));
  expect(results.map((r) => r.status).sort()).toEqual([202, 202, 202, 202, 429, 429]);
  expect(results.find((r) => r.status === 429)!.body.error).toMatch(/4 times an hour/);
  await api.call("DELETE", `/boards/${boards[0]}`, first.owner.token);
  expect((await ask(boards[5]!)).status).toBe(429);
  const last = await first.ask(first.editor);
  expect(last.status).toBe(202);
  await first.finished(last.body.job.id);
});

it("stops everyone at the daily limit", async () => {
  await api.db.aiUsage.create({ data: { userId: "someone" } });
  const limited = await start({ AI_DAILY_LIMIT: "1" });
  try {
    const { ask, editor } = await setup(limited);
    expect(await ask(editor)).toMatchObject({ status: 429, body: { error: expect.stringMatching(/free limit for today/) } });
    expect(asked).toHaveLength(0);
  } finally {
    await limited.stop();
  }
});

it("is off without a key, while everything else works", async () => {
  const off = await start({ GEMINI_API_KEY: "" });
  try {
    const { ask, path, editor } = await setup(off);
    expect((await ask(editor)).status).toBe(503);
    expect((await off.call("GET", path, editor.token)).body).toEqual({ available: false, jobs: [] });
  } finally {
    await off.stop();
  }
});

it("times out, even if the model never answers", async () => {
  const quick = await start({ AI_TIMEOUT_SECONDS: "1" });
  try {
    const { ask, finished, editor } = await setup(quick);
    model = () => new Promise(() => {});
    expect((await finished((await ask(editor)).body.job.id)).error).toMatch(/too long to answer/);
    expect(asked[0]!.signal.aborted).toBe(true);
  } finally {
    await quick.stop();
  }
});

it("ends the current job when the server stops, and doesn't wait for the model", async () => {
  const stopping = await start();
  const { ask, job, editor } = await setup(stopping);
  model = () => new Promise(() => {});
  const { id } = (await ask(editor)).body.job;
  await expect.poll(async () => (await job(id)).status).toBe("PROCESSING");
  const begin = Date.now();
  await stopping.stop();
  expect(Date.now() - begin).toBeLessThan(4000);
  expect(await api.db.aiJob.findUnique({ where: { id } })).toMatchObject({ status: "FAILED", error: expect.stringMatching(/restarted/) });
});

it("ends jobs that a killed process or a missing worker left behind", async () => {
  const { path, editor, boardId } = await setup();
  const old = new Date(Date.now() - 10 * 60_000);
  const data = { boardId, userId: editor.id, type: "SUMMARY" as const, input: {}, createdAt: old, updatedAt: old };
  await api.db.aiJob.createMany({ data: [{ ...data, status: "PENDING" }, { ...data, status: "PROCESSING" }] });
  const { jobs } = (await api.call("GET", path, editor.token)).body;
  expect(jobs.map((j: { status: string }) => j.status)).toEqual(["FAILED", "FAILED"]);
  expect(asked).toHaveLength(0);
});

it("lets separate workers take the jobs, each exactly once, and keeps to the limit per minute", async () => {
  // Together with the API's own runner, this makes three on one database.
  const settings = { ...loadAiSettings(env), AI_REQUESTS_PER_MINUTE: 1 };
  const made: string[] = [];
  const worker = () => createRunner({ db: api.db, settings, log: pino({ level: "silent" }), pollMs: 20, model: async (r) => (made.push(r.data), GROUPS) });
  const workers = [worker(), worker()];
  try {
    const sets = await Promise.all([setup(), setup(), setup(), setup()]);
    const jobs = await Promise.all(sets.map(async (s) => s.finished((await s.ask(s.editor)).body.job.id)));
    expect(jobs.map((j) => j.status)).toEqual(Array(4).fill("COMPLETED"));
    expect(asked.length + made.length).toBe(4);
    expect(made.length).toBeLessThanOrEqual(2);
    expect(await api.db.aiJob.findMany({ where: { id: { in: jobs.map((j) => j.id) } }, select: { attempts: true } })).toEqual(Array(4).fill({ attempts: 1 }));
  } finally {
    await Promise.all(workers.map((w) => w.stop()));
  }
});

const CRITIQUE = { type: "CRITIQUE" };
const POINTS = JSON.stringify({ overview: "Two problems.", points: [{ kind: "risk", text: "Users leave.", refs: ["n1"] }, { kind: "question", text: "Since when?", refs: [] }] });

it("critiques a board with one request, and changes neither objects nor comments", async () => {
  const { ask, finished, commenter, viewer, outsider, boardId } = await setup();
  model = async () => POINTS;
  expect((await ask(viewer, CRITIQUE)).status).toBe(403);
  expect((await ask(outsider, CRITIQUE)).status).toBe(404);
  expect(asked).toHaveLength(0);
  const before = await boardInDatabase(api, boardId);
  const { status, body } = await ask(commenter, CRITIQUE);
  expect(status).toBe(202);
  expect(await finished(body.job.id)).toMatchObject({
    type: "CRITIQUE", status: "COMPLETED",
    result: { overview: "Two problems.", points: [{ kind: "risk", objects: [{ id: "a", text: "Login fails" }] }, { kind: "question", objects: [] }], read: 2, total: 2 },
  });
  expect(asked).toHaveLength(1);
  // The text of the board, and nobody's name or address.
  expect(JSON.parse(asked[0]!.data)).toEqual({ items: [{ ref: "n1", kind: "sticky", text: "Login fails" }, { ref: "n2", kind: "sticky", text: "Slow page" }] });
  expect(await boardInDatabase(api, boardId)).toEqual(before);
  expect(await api.db.comment.count({ where: { boardId } })).toBe(0);
  expect(await api.db.notification.count({ where: { boardId } })).toBe(0);
});

it.each([
  ["a malformed answer", async () => '{"overview":"O","points":"none"}', /Nothing was changed/],
  ["a failing service", async () => Promise.reject(new AiError("busy", "The AI is busy.")), /AI is busy/],
])("reports a critique that ends with %s, without trying again", async (_name, answer, message) => {
  const { ask, finished, editor } = await setup();
  model = answer as typeof model;
  const { body } = await ask(editor, CRITIQUE);
  expect(await finished(body.job.id)).toMatchObject({ status: "FAILED", result: null, error: expect.stringMatching(message) });
  expect(asked).toHaveLength(1);
});
