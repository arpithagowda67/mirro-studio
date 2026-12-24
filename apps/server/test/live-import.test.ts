import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { CanvasObject } from "@mirro/board";
import { startApi, testUrl, type TestApi } from "./helpers.ts";
import { boardInDatabase, connected, note, savedRows, setupBoard } from "./live-helpers.ts";

let api: TestApi;
let t: Awaited<ReturnType<typeof setupBoard>>;
beforeAll(async () => {
  api = await startApi();
});
afterAll(() => api.stop());
beforeEach(async () => {
  t = await setupBoard(api);
});

const copyOf = (count: number, fields: Partial<CanvasObject> = {}) =>
  Array.from({ length: count }, (_, i) => note(randomUUID(), { x: i * 10, z: i, text: `old ${i}`, ...fields }));
const asBoard = (objects: CanvasObject[]) => Object.fromEntries(objects.map((object) => [object.id, object]));
const send = (objects: unknown, { token } = t.editor, server = api) =>
  server.call("POST", `/boards/${t.boardId}/import`, token, { objects });
const sessions = () => api.db.boardSession.count({ where: { boardId: t.boardId } });

describe("an import", () => {
  it("adds the whole copy, shows it to everyone at once, and keeps it", async () => {
    const [asha, vik] = await Promise.all([connected(api, t.boardId, t.editor), connected(api, t.boardId, t.viewer)]);
    asha.edit({ own: note("own") });
    await asha.allSaved();
    const rows = await savedRows(api, t.boardId);
    const copy = [...copyOf(3), note(randomUUID(), { type: "connector", w: -50, h: -20, color: "slate" })];
    expect(await send(copy)).toEqual({ status: 200, body: { added: 4, known: 0 } });
    const all = { own: note("own"), ...asBoard(copy) };
    await Promise.all([asha.shows(all), vik.shows(all)]);
    expect(await boardInDatabase(api, t.boardId)).toEqual(all);
    expect(await savedRows(api, t.boardId)).toBe(rows + 1);
    // On record as the importer's work, like everything else on the board.
    expect(await api.db.boardSession.groupBy({ by: ["userId"], where: { boardId: t.boardId }, _count: true })).toEqual([
      { userId: t.editor.id, _count: 2 },
    ]);
  });

  it("works when nobody has the board open, and with a copy of several megabytes", async () => {
    const copy = copyOf(800, { text: "x".repeat(5000) });
    expect(await send(copy, t.owner)).toMatchObject({ status: 200, body: { added: 800 } });
    expect(await boardInDatabase(api, t.boardId)).toEqual(asBoard(copy));
    const vik = await connected(api, t.boardId, t.viewer);
    await vik.shows(asBoard(copy));
  });

  it("gives objects that can be edited, deleted and undone like any others", async () => {
    const [asha, olga] = await Promise.all([connected(api, t.boardId, t.editor), connected(api, t.boardId, t.owner)]);
    const copy = copyOf(2);
    const [a, b] = copy.map(({ id }) => id) as [string, string];
    await send(copy);
    await Promise.all([asha.shows(asBoard(copy)), olga.shows(asBoard(copy))]);
    // The import itself is not an undo step.
    expect(asha.history.canUndo()).toBe(false);
    asha.type(a, "asha old 0");
    olga.type(a, "old 0 olga");
    olga.edit({ [b]: null });
    await Promise.all([asha.allSaved(), olga.allSaved()]);
    await expect.poll(() => asha.text(a)).toBe("asha old 0 olga");
    await expect.poll(() => asha.objects[b]).toBeUndefined();
    // The importer can't take back someone else's deletion, but its author can.
    asha.edit({ [b]: { x: 99, y: 0 } });
    olga.history.undo();
    await asha.shows({ ...asBoard(copy), [a]: { ...copy[0], text: "asha old 0 olga" } });
    asha.history.undo();
    await olga.shows({ ...asBoard(copy), [a]: { ...copy[0], text: "old 0 olga" } });
    await Promise.all([asha.allSaved(), olga.allSaved()]);
    expect([asha.closedWith, olga.closedWith]).toEqual([undefined, undefined]);
  });
});

describe("repeating an import", () => {
  it("adds nothing twice, changes nothing and brings nothing back", async () => {
    const asha = await connected(api, t.boardId, t.editor);
    const copy = copyOf(3);
    await send(copy);
    await asha.shows(asBoard(copy));
    asha.edit({ [copy[0]!.id]: null, [copy[1]!.id]: { text: "changed since", x: 500, y: 0 } });
    await asha.allSaved();
    const before = await boardInDatabase(api, t.boardId);
    const rows = await savedRows(api, t.boardId);
    expect((await send(copy)).body).toEqual({ added: 0, known: 3 });
    expect((await send(copy, t.owner)).body).toEqual({ added: 0, known: 3 });
    expect(await boardInDatabase(api, t.boardId)).toEqual(before);
    expect(await savedRows(api, t.boardId)).toBe(rows);
    expect(Object.keys(before)).toHaveLength(2);
  });

  it("never replaces a shared object that has the same ID", async () => {
    const olga = await connected(api, t.boardId, t.owner);
    const copy = copyOf(2);
    olga.edit({ [copy[0]!.id]: { ...copy[0]!, text: "shared work" } });
    await olga.allSaved();
    expect((await send(copy)).body).toEqual({ added: 1, known: 1 });
    await olga.shows({ ...asBoard(copy), [copy[0]!.id]: { ...copy[0], text: "shared work" } });
  });

  it("the same copy ten times at once is added once", async () => {
    const copy = copyOf(20);
    const answers = await Promise.all(Array.from({ length: 10 }, (_, i) => send(copy, i % 2 ? t.editor : t.owner)));
    expect(answers.map(({ status }) => status)).toEqual(Array(10).fill(200));
    expect(answers.map(({ body }) => body.added).sort((a, b) => b - a)).toEqual([20, ...Array(9).fill(0)]);
    expect(await savedRows(api, t.boardId)).toBe(1);
    expect(await boardInDatabase(api, t.boardId)).toEqual(asBoard(copy));
  });

  it("the same copy on two servers at once, as during a restart, is added once", async () => {
    const second = await startApi();
    try {
      for (let round = 0; round < 5; round++) {
        const copy = copyOf(20);
        const rows = await savedRows(api, t.boardId);
        const answers = await Promise.all([api, second, api, second].map((server) => send(copy, t.editor, server)));
        expect(answers.map(({ body }) => body.added).sort((a, b) => b - a)).toEqual([20, 0, 0, 0]);
        expect(await savedRows(api, t.boardId)).toBe(rows + 1);
      }
    } finally {
      await second.stop();
    }
  });
});

it("different copies and edits at the same time all end up on the board", async () => {
  const [asha, olga] = await Promise.all([connected(api, t.boardId, t.editor), connected(api, t.boardId, t.owner)]);
  const copies = Array.from({ length: 4 }, () => copyOf(10));
  const work = copies.map((copy, i) => send(copy, i % 2 ? t.editor : t.owner));
  for (let i = 0; i < 40; i++) {
    asha.edit({ [`a${i}`]: note(`a${i}`) });
    olga.edit({ [`o${i}`]: note(`o${i}`) });
    if (i % 4 === 0) await new Promise((done) => setTimeout(done, 5));
  }
  expect((await Promise.all(work)).map(({ body }) => body.added)).toEqual([10, 10, 10, 10]);
  await Promise.all([asha.allSaved(), olga.allSaved()]);
  const stored = await boardInDatabase(api, t.boardId);
  expect(Object.keys(stored)).toHaveLength(120);
  await Promise.all([asha.shows(stored), olga.shows(stored)]);
});

describe("permission", () => {
  it.each([["viewer", 403], ["commenter", 403], ["outsider", 404]] as const)("a %s can't import", async (who, status) => {
    expect((await send(copyOf(1), t[who])).status).toBe(status);
    expect(await savedRows(api, t.boardId)).toBe(0);
  });

  it("needs a sign-in and an existing board", async () => {
    expect((await api.call("POST", `/boards/${t.boardId}/import`, undefined, { objects: copyOf(1) })).status).toBe(401);
    expect((await send(copyOf(1), { ...t.editor, token: "nonsense" })).status).toBe(401);
    expect((await api.call("POST", `/boards/${randomUUID()}/import`, t.editor.token, { objects: copyOf(1) })).status).toBe(404);
  });

  // Straight in the database: a request for it would wait until the import is over.
  const membership = () => ({ where: { boardId: t.boardId, userId: t.editor.id } });
  it.each([
    ["the role is lowered", 403, () => api.db.boardMember.updateMany({ ...membership(), data: { role: "VIEWER" } })],
    ["the person is removed", 404, () => api.db.boardMember.deleteMany(membership())],
    ["the board is deleted", 404, () => api.db.board.delete({ where: { id: t.boardId } })],
    ["the password is changed", 401, () => api.db.user.update({ where: { id: t.editor.id }, data: { tokenVersion: { increment: 1 } } })],
  ] as const)("is checked again when saving: %s after the request was let in", async (_what, status, change) => {
    const real = api.db.$transaction.bind(api.db) as (...args: unknown[]) => Promise<unknown>;
    const spy = vi.spyOn(api.db, "$transaction").mockImplementationOnce((async (...args: unknown[]) => {
      spy.mockRestore();
      await change();
      return real(...args);
    }) as never);
    expect((await send(copyOf(1))).status).toBe(status);
    expect(await savedRows(api, t.boardId)).toBe(0);
  });
});

describe("a copy that isn't right is refused as a whole", () => {
  const bad = (fields: object) => () => [...copyOf(2), { ...copyOf(1)[0], ...fields }];
  it.each<[string, number, () => unknown]>([
    ["an unknown type", 422, bad({ type: "frame" })],
    ["an unknown colour", 422, bad({ color: "red" })],
    ["a missing position", 422, bad({ x: undefined })],
    ["a position that is text", 422, bad({ y: "10" })],
    ["a position out of range", 422, bad({ x: 1e10 })],
    ["no number", 422, bad({ w: null })],
    ["text that is too long", 422, bad({ text: "x".repeat(50_001) })],
    ["text that is too large once stored", 422, bad({ text: "\u0001".repeat(40_000) })],
    ["a strange ID", 422, bad({ id: "__proto__" })],
    ["a forged deletion mark", 422, bad({ "deletedBy:12345": true })],
    ["a forged creation mark", 422, bad({ hiddenBy: "12345" })],
    ["any other extra field", 422, bad({ locked: true })],
    ["something that is no object", 422, () => [...copyOf(1), null]],
    ["the same object twice", 422, () => { const [a] = copyOf(1); return [a, a]; }],
    ["no objects", 422, () => []],
    ["no list", 422, () => "objects"],
    ["too many objects", 413, () => Array(10_001).fill(0)],
    ["too much data", 413, () => copyOf(1300, { text: "x".repeat(5000) })],
  ])("%s", async (_what, status, objects) => {
    const olga = await connected(api, t.boardId, t.owner);
    olga.edit({ n: note("n") });
    await olga.allSaved();
    const before = [await savedRows(api, t.boardId), await sessions()];
    const answer = await send(objects());
    expect(answer.status).toBe(status);
    expect(answer.body.error).toMatch(/Nothing was imported/);
    expect([await savedRows(api, t.boardId), await sessions()]).toEqual(before);
    // Nobody else notices, and the board goes on working.
    olga.edit({ m: note("m") });
    await olga.allSaved();
    expect(await boardInDatabase(api, t.boardId)).toEqual({ n: note("n"), m: note("m") });
    expect(olga.closedWith).toBeUndefined();
  });

  it("other requests still can't send large bodies", async () => {
    const answer = await api.call("PATCH", `/boards/${t.boardId}`, t.owner.token, { title: "x".repeat(1_100_000) });
    expect(answer.status).toBe(413);
  });
});

describe("failures", () => {
  it.each([["before", 0], ["after", 1]] as const)("the database fails just %s the commit: says so, and a retry completes it", async (when, rows) => {
    const olga = await connected(api, t.boardId, t.owner);
    const copy = copyOf(5);
    const real = api.db.$transaction.bind(api.db) as (...args: unknown[]) => Promise<unknown>;
    const spy = vi.spyOn(api.db, "$transaction").mockImplementationOnce((async (...args: unknown[]) => {
      spy.mockRestore();
      if (when === "after") await real(...args);
      throw new Error("The database went away");
    }) as never);
    const failed = await send(copy);
    expect(failed.status).toBe(503);
    expect(failed.body.error).toMatch(/try again/);
    expect(await savedRows(api, t.boardId)).toBe(rows);
    // It's unclear what was saved, so everyone starts from the database again.
    await olga.isClosed(1013);
    expect(await send(copy)).toMatchObject({ status: 200, body: when === "after" ? { added: 0, known: 5 } : { added: 5, known: 0 } });
    expect(await savedRows(api, t.boardId)).toBe(1);
    await olga.connect(api);
    await olga.shows(asBoard(copy));
  });

  it("the database refuses the last write: nothing of the import stays behind", async () => {
    const name = `refuse_${randomUUID().replaceAll("-", "")}`;
    await api.db.$executeRawUnsafe(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'disk full'; END $$`);
    try {
      await api.db.$executeRawUnsafe(
        `CREATE TRIGGER ${name} BEFORE INSERT ON "BoardUpdate" FOR EACH ROW WHEN (NEW."boardId" = '${t.boardId}') EXECUTE FUNCTION ${name}()`,
      );
      expect((await send(copyOf(5))).status).toBe(503);
      expect([await savedRows(api, t.boardId), await sessions()]).toEqual([0, 0]);
    } finally {
      await api.db.$executeRawUnsafe(`DROP FUNCTION ${name} CASCADE`);
    }
    expect((await send(copyOf(5))).body).toEqual({ added: 5, known: 0 });
  });

  it("the browser goes away in the middle: all or nothing, and a retry completes it", async () => {
    const copy = copyOf(200, { text: "x".repeat(2000) });
    for (const ms of [1, 5, 15, 30, 60]) {
      const request = fetch(`${api.url}/api/boards/${t.boardId}/import`, {
        method: "POST",
        headers: { Authorization: `Bearer ${t.editor.token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ objects: copy }),
        signal: AbortSignal.timeout(ms),
      });
      await request.catch(() => {});
      expect([0, 200]).toContain(Object.keys(await boardInDatabase(api, t.boardId)).length);
    }
    const { status, body } = await send(copy);
    expect([status, body.added + body.known]).toEqual([200, 200]);
    expect(await savedRows(api, t.boardId)).toBe(1);
    expect(await boardInDatabase(api, t.boardId)).toEqual(asBoard(copy));
  });

  it("the server shuts down: what it confirmed is saved, and the rest can be sent again", async () => {
    const first = await startApi();
    const copies = Array.from({ length: 6 }, () => copyOf(50));
    const work = copies.map((copy) => send(copy, t.editor, first).catch(() => ({ status: 0, body: null })));
    await Promise.race(work);
    await first.stop();
    const answers = await Promise.all(work);
    const stored = await boardInDatabase(api, t.boardId);
    answers.forEach(({ status }, i) => {
      if (status === 200) expect(stored).toMatchObject(asBoard(copies[i]!));
    });
    expect(answers.some(({ status }) => status === 200)).toBe(true);
    for (const copy of copies) expect((await send(copy)).status).toBe(200);
    expect(Object.keys(await boardInDatabase(api, t.boardId))).toHaveLength(300);
    expect(await savedRows(api, t.boardId)).toBe(6);
  });
});

it("repairs half an emoji in a copy and keeps all other text, the same for everyone", async () => {
  // This server also tells what it has in its own memory, which is what the API answers with.
  const server = await startApi(testUrl, undefined, undefined, { ENABLE_EVAL_API: "true" });
  const vik = await connected(server, t.boardId, t.viewer);
  const texts = ["a\ud83db", "\ude00", "😀 👩‍👩‍👧‍👦 🇮🇳", "ನಮಸ್ಕಾರ नमस्ते 你好 مرحبا"];
  const copy = texts.map((text, i) => note(randomUUID(), { z: i, text }));
  expect(await send(copy, t.editor, server)).toEqual({ status: 200, body: { added: 4, known: 0 } });
  const repaired = copy.map((o, i) => ({ ...o, text: ["a\ufffdb", "\ufffd", ...texts.slice(2)][i]! }));
  expect((await server.call("GET", `/boards/${t.boardId}/objects`, t.viewer.token)).body.objects).toEqual(repaired);
  await vik.shows(asBoard(repaired));
  await (await connected(server, t.boardId, t.viewer)).shows(asBoard(repaired));
  await server.stop();
  expect(await boardInDatabase(api, t.boardId)).toEqual(asBoard(repaired));
});
