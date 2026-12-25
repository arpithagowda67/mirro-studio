import { createHash, randomUUID } from "node:crypto";
import { gzipSync } from "node:zlib";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CLOSE, importObjects, readObjects, RESTORE_LIMIT, type CanvasObject } from "@mirro/board";
import { KEEP } from "../src/live/versions.ts";
import type { LiveOptions } from "../src/live/gateway.ts";
import { startApi, testUrl, type TestApi } from "./helpers.ts";
import { boardInDatabase, change, connected, note, openTab, savedRows, setupBoard, type Tab } from "./live-helpers.ts";

// The history of a board: which versions there are, who may use them, and that restoring one is all or
// nothing, whatever others do and whatever fails.

const start = (live?: LiveOptions) => startApi(testUrl, undefined, live, { ENABLE_EVAL_API: "true" });
let api: TestApi;
let t: Awaited<ReturnType<typeof setupBoard>>;
const servers = new Set<TestApi>();
async function another(live?: LiveOptions) {
  const server = await start(live);
  servers.add(server);
  return server;
}
beforeAll(async () => {
  api = await start();
});
afterAll(() => api.stop());
beforeEach(async () => {
  t = await setupBoard(api);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all([...servers].map((server) => server.stop()));
  servers.clear();
});

const path = () => `/boards/${t.boardId}/versions`;
interface Shown {
  id: string; kind: string; name: string | null; objectCount: number; contributors: string[]; createdBy: string | null; restoredTo: string | null; createdAt: string;
}
const list = async (from = api): Promise<Shown[]> => {
  const { status, body } = await from.call("GET", path(), t.owner.token);
  expect(status).toBe(200);
  return body.versions;
};
/** Saves the board as a version and returns its ID. */
async function save(name?: string, user = t.editor, from = api): Promise<string> {
  const id = randomUUID();
  const { status, body } = await from.call("POST", path(), user.token, { id, name });
  expect(status).toBe(201);
  expect(body.version).toMatchObject({ id, kind: "MANUAL", name: name ?? null });
  return id;
}
const restore = (id: string, user = t.editor, restoreId: string = randomUUID(), from = api) =>
  from.call("POST", `${path()}/${id}/restore`, user.token, { restoreId });
const objectsOf = async (id: string) => (await api.call("GET", `${path()}/${id}`, t.owner.token)).body.objects as CanvasObject[];
const asObjects = (list: CanvasObject[]) => Object.fromEntries(list.map((o) => [o.id, o]));
const versionsInDatabase = () => api.db.boardVersion.findMany({ where: { boardId: t.boardId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });

async function edit(tab: Tab, changes: Parameters<Tab["edit"]>[0]) {
  tab.edit(changes);
  await tab.allSaved();
}
/** Asha has made a board, saved a version of it, and then changed everything. */
async function changedBoard() {
  const asha = await connected(api, t.boardId, t.editor);
  await edit(asha, { a: note("a", { text: "first" }), b: note("b", { x: 300 }), c: note("c") });
  const id = await save("Start");
  const then = asha.objects;
  await edit(asha, { a: { text: "second" }, b: null, c: { x: 5, y: 5, color: "pink" }, d: note("d") });
  return { asha, id, then, now: asha.objects };
}

describe("versions", () => {
  it("are listed newest first with name, time, author, contributors and size, and show the board of then", async () => {
    expect(await list()).toEqual([]);
    const asha = await connected(api, t.boardId, t.editor);
    await edit(asha, { a: note("a", { text: "one" }) });
    const first = await save("Draft");
    const olga = await connected(api, t.boardId, t.owner);
    await edit(olga, { b: note("b") });
    const second = await save(undefined, t.owner);
    await edit(asha, { a: null });
    expect(await list()).toMatchObject([
      { id: second, name: null, createdBy: "Olga", contributors: ["Olga"], objectCount: 2 },
      { id: first, name: "Draft", createdBy: "Asha", contributors: ["Asha"], objectCount: 1 },
    ]);
    expect(asObjects(await objectsOf(first))).toEqual({ a: note("a", { text: "one" }) });
    expect(Object.keys(asObjects(await objectsOf(second))).sort()).toEqual(["a", "b"]);
    // Looking at them changed nothing.
    expect(Object.keys(await boardInDatabase(api, t.boardId))).toEqual(["b"]);
  });

  it("saved by hand: repeating the request makes no second one, and there is a limit that never deletes any", async () => {
    const id = randomUUID();
    for (let i = 0; i < 2; i++) expect((await api.call("POST", path(), t.editor.token, { id, name: "x" })).status).toBe(201);
    expect(await list()).toHaveLength(1);
    for (let i = 1; i < KEEP.MANUAL; i++) await save(`v${i}`);
    const { status, body } = await api.call("POST", path(), t.editor.token, { id: randomUUID() });
    expect(status).toBe(409);
    expect(body.error).toContain("The owner has to delete one first");
    expect(await list()).toHaveLength(KEEP.MANUAL);
    expect((await api.call("DELETE", `${path()}/${id}`, t.owner.token)).status).toBe(204);
    await save("fits again");
  });

  it("are made automatically while people edit, when the last one leaves, and only if something changed", async () => {
    const quick = await another({ versionEveryMs: 300, versionOnLeaveMs: 600_000, syncEveryMs: 50 });
    const asha = await connected(quick, t.boardId, t.editor);
    await edit(asha, { a: note("a") });
    await expect.poll(async () => (await list()).length).toBe(1);
    expect((await list())[0]).toMatchObject({ kind: "AUTO", createdBy: null, contributors: ["Asha"], objectCount: 1 });
    await new Promise((done) => setTimeout(done, 700));
    expect(await list()).toHaveLength(1);
    await edit(asha, { b: note("b") });
    await expect.poll(async () => (await list()).length).toBe(2);

    const leaving = await another({ versionEveryMs: 600_000, versionOnLeaveMs: 0 });
    const olga = await connected(leaving, t.boardId, t.owner);
    await olga.disconnect();
    await edit(asha, { c: note("c") });
    await asha.disconnect();
    const again = await connected(leaving, t.boardId, t.owner);
    await edit(again, { d: note("d") });
    const count = (await list()).length;
    await again.disconnect();
    await expect.poll(async () => (await list())[0]).toMatchObject({ kind: "AUTO", objectCount: 4 });
    expect((await list()).length).toBe(count + 1);
  });

  it("an existing board gets its first version when it is next opened", async () => {
    const asha = await connected(api, t.boardId, t.editor);
    await edit(asha, { a: note("a"), b: note("b") });
    await asha.disconnect();
    await api.db.board.update({ where: { id: t.boardId }, data: { createdAt: new Date(Date.now() - 86_400_000) } });
    await connected(await another(), t.boardId, t.viewer);
    await expect.poll(async () => (await list())[0]).toMatchObject({ kind: "AUTO", objectCount: 2, contributors: ["Asha"] });
  });

  it("the oldest automatic ones go, the others stay", async () => {
    const asha = await connected(api, t.boardId, t.editor);
    await edit(asha, { a: note("a") });
    const manual = await save("Keep me");
    const old = Array.from({ length: KEEP.AUTO }, (_, i) => ({
      boardId: t.boardId, id: randomUUID(), state: new Uint8Array(1), createdAt: new Date(2020, 0, i + 1),
    }));
    await api.db.boardVersion.createMany({ data: old });
    await edit(asha, { b: note("b") });
    const quick = await another({ versionEveryMs: 0 });
    await connected(quick, t.boardId, t.viewer);
    await expect.poll(async () => (await list()).filter(({ kind }) => kind === "AUTO").map(({ id }) => id)).not.toContain(old[0]!.id);
    const now = await list();
    expect(now.filter(({ kind }) => kind === "AUTO")).toHaveLength(KEEP.AUTO);
    expect(now.map(({ id }) => id)).toContain(manual);
    expect(now.map(({ id }) => id)).toContain(old[1]!.id);
  });

  it("two servers with the same board don't both make one", async () => {
    const live = { versionEveryMs: 400, syncEveryMs: 50 };
    const [one, two] = await Promise.all([another(live), another(live)]);
    const asha = await connected(one, t.boardId, t.editor);
    const olga = await connected(two, t.boardId, t.owner);
    await edit(asha, { a: note("a") });
    await olga.shows(asha.objects);
    await expect.poll(async () => (await list()).length).toBe(1);
    await new Promise((done) => setTimeout(done, 700));
    expect(await list()).toHaveLength(1);
  });
});

describe("restoring", () => {
  it("shows the old board to everyone, saves the one before, and that can be restored too", async () => {
    const { asha, id, then, now } = await changedBoard();
    const vik = await connected(api, t.boardId, t.viewer);
    const restoreId = randomUUID();
    const { status, body } = await restore(id, t.editor, restoreId);
    expect(status).toBe(200);
    expect(body).toEqual({ changed: 2, removed: 1, returned: 1, beforeId: restoreId });
    await asha.shows(then);
    await vik.shows(then);
    expect(await boardInDatabase(api, t.boardId)).toEqual(then);
    const [before] = await list();
    const started = (await list()).find((version) => version.id === id)!;
    expect(before).toMatchObject({ id: restoreId, kind: "BEFORE_RESTORE", createdBy: "Asha", restoredTo: started.createdAt, objectCount: 3 });
    expect(asObjects(await objectsOf(restoreId))).toEqual(now);
    expect(asha.restores).toMatchObject([{ id: restoreId, by: "Asha", to: started.createdAt }]);
    expect(vik.restores).toEqual(asha.restores);

    expect((await restore(restoreId, t.owner)).status).toBe(200);
    await asha.shows(now);
    await vik.shows(now);
    // Editing goes on as usual.
    await edit(asha, { b: note("b2"), a: { x: 40 } });
    await vik.shows(asha.objects);
  });

  it("nothing happens if the board already looks like that, or if the request is repeated", async () => {
    const { asha, id, then } = await changedBoard();
    const restoreId = randomUUID();
    expect((await restore(id, t.editor, restoreId)).body.beforeId).toBe(restoreId);
    const rows = await savedRows(api, t.boardId);
    await edit(asha, { later: note("later") });
    // The answer got lost and the browser asks again: this must not undo what came after.
    expect((await restore(id, t.editor, restoreId)).status).toBe(200);
    expect(asha.objects).toHaveProperty("later");
    await edit(asha, { later: null });
    expect((await restore(id)).body).toEqual({ changed: 0, removed: 0, returned: 0, beforeId: null });
    expect(await savedRows(api, t.boardId)).toBe(rows + 2 + 1);
    expect(asha.restores).toHaveLength(1);
    expect(await boardInDatabase(api, t.boardId)).toEqual(then);
  });

  it("keeps the last 10 versions from before a restore, and no other kind of version is touched", async () => {
    expect(KEEP.BEFORE_RESTORE).toBe(10);
    const { asha, id: start, then, now } = await changedBoard();
    const changed = await save("Changed");
    const quick = await another({ versionEveryMs: 0 });
    await edit(asha, { extra: note("extra") });
    await connected(quick, t.boardId, t.viewer);
    await expect.poll(async () => (await list()).some(({ kind }) => kind === "AUTO")).toBe(true);
    // Otherwise this server would go on making automatic versions.
    servers.delete(quick);
    await quick.stop();
    const others = async () => (await versionsInDatabase()).filter(({ kind }) => kind !== "BEFORE_RESTORE");
    const fromBefore = async () => (await list()).filter(({ kind }) => kind === "BEFORE_RESTORE").map(({ id }) => id);
    const untouched = await others();

    // Back and forth, so that every restore changes something. `made` has the newest first, like the list.
    const made: string[] = [];
    const states = [now, then];
    async function next() {
      const restoreId = randomUUID();
      const board = asha.objects;
      const target = made.length % 2;
      expect((await restore([changed, start][target]!, t.editor, restoreId)).body.beforeId).toBe(restoreId);
      made.unshift(restoreId);
      await asha.shows(states[target]!);
      expect(asObjects(await objectsOf(restoreId))).toEqual(board);
    }
    for (let i = 1; i <= 10; i++) {
      await next();
      expect(await fromBefore()).toEqual(made);
    }

    // At the limit, a restore that changes nothing makes no version, so it doesn't push one out either.
    expect((await restore(start)).body).toEqual({ changed: 0, removed: 0, returned: 0, beforeId: null });
    expect(await fromBefore()).toEqual(made);

    // Each further one pushes out exactly the oldest.
    for (let i = 0; i < 2; i++) {
      await next();
      expect(await fromBefore()).toEqual(made.slice(0, 10));
    }
    expect((await restore(made.at(-1)!)).status).toBe(404);

    expect(await others()).toEqual(untouched);
    expect(await boardInDatabase(api, t.boardId)).toEqual(then);
    // The oldest one that is left still works.
    const oldest = asObjects(await objectsOf(made[9]!));
    expect((await restore(made[9]!)).status).toBe(200);
    await asha.shows(oldest);
    expect(await boardInDatabase(api, t.boardId)).toEqual(oldest);
    expect(asha.closedWith).toBeUndefined();
  });

  it("two at the same moment happen one after the other", async () => {
    const { asha, id, then, now } = await changedBoard();
    const changed = await save("Changed");
    const answers = await Promise.all([restore(id), restore(changed, t.owner), restore(id, t.owner)]);
    expect(answers.map(({ status }) => status)).toEqual([200, 200, 200]);
    await expect.poll(async () => JSON.stringify(asha.objects) === JSON.stringify(readObjects(asha.doc))).toBe(true);
    const stored = await boardInDatabase(api, t.boardId);
    expect([then, now]).toContainEqual(stored);
    await asha.shows(stored);
  });

  it("works on a board of a restarted server, after snapshots, and with imported and API-made objects", async () => {
    const server = await another({ snapshotEvery: 5 });
    const asha = await connected(server, t.boardId, t.editor);
    const old = note(randomUUID(), { text: "imported" });
    expect((await server.call("POST", `/boards/${t.boardId}/import`, t.editor.token, { objects: [old] })).status).toBe(200);
    expect((await server.call("POST", `/boards/${t.boardId}/objects`, t.editor.token, { type: "sticky", x: 1, y: 2, text: "api" })).status).toBe(201);
    await expect.poll(() => Object.keys(asha.objects).length).toBe(2);
    const then = asha.objects;
    const id = await save("With both", t.editor, server);
    await edit(asha, Object.fromEntries(Object.keys(then).map((key) => [key, null])));
    for (let i = 0; i < 25; i++) await edit(asha, { [`n${i}`]: note(`n${i}`) });
    await expect.poll(() => api.db.boardSnapshot.count({ where: { boardId: t.boardId } })).toBe(2);
    const fresh = await another({ snapshotEvery: 5 });
    expect((await restore(id, t.owner, randomUUID(), fresh)).status).toBe(200);
    expect(await boardInDatabase(api, t.boardId)).toEqual(then);
    const later = await connected(await another(), t.boardId, t.viewer);
    await later.shows(then);
    // An old copy is still recognised, so importing it again adds nothing.
    expect((await server.call("POST", `/boards/${t.boardId}/import`, t.editor.token, { objects: [old] })).body).toEqual({ added: 0, known: 1 });
  });

  it("reaches people on another server, who hear of it before the board changes", async () => {
    const { id, then } = await changedBoard();
    const other = await another({ syncEveryMs: 50 });
    const olga = await connected(other, t.boardId, t.owner);
    await restore(id);
    await olga.shows(then);
    expect(olga.restores).toHaveLength(1);
    await edit(olga, { more: note("more") });
    expect(Object.keys(await boardInDatabase(api, t.boardId)).sort()).toEqual(["a", "b", "c", "more"]);
  });
});

describe("others who edit meanwhile", () => {
  it("everything confirmed before is in the version from before, and everything after stays on the board", async () => {
    const { asha, id, then } = await changedBoard();
    const olga = await connected(api, t.boardId, t.owner);
    const ids: string[] = [];
    let answered = false;
    const restoreId = randomUUID();
    const restoring = new Promise((done) => setTimeout(done, 60)).then(() => restore(id, t.owner, restoreId)).finally(() => (answered = true));
    for (let i = 0; !answered || i < 40; i++) {
      const tab = i % 2 ? asha : olga;
      tab.edit({ [`n${i}`]: note(`n${i}`) });
      ids.push(`n${i}`);
      await new Promise((done) => setTimeout(done, 4));
    }
    expect((await restoring as { status: number }).status).toBe(200);
    await Promise.all([asha.allSaved(), olga.allSaved()]);
    const board = await boardInDatabase(api, t.boardId);
    const before = asObjects(await objectsOf(restoreId));
    expect(ids.some((n) => n in before)).toBe(true);
    expect(ids.some((n) => n in board)).toBe(true);
    // Each is in exactly one of the two: none is lost, and none survived the restore unasked.
    for (const n of ids) expect([n, n in before, n in board]).toEqual([n, !(n in board), !(n in before)]);
    for (const key of Object.keys(then)) expect(board[key]).toEqual(then[key]);
    await asha.shows(board);
    await olga.shows(board);
  });

  it("someone who was offline hears of it on joining, and their edits are merged and nothing is refused", async () => {
    const { asha, id, then } = await changedBoard();
    const olga = await connected(api, t.boardId, t.owner);
    expect(olga.joinedRestored).toBeNull();
    await olga.shows(asha.objects);
    await olga.disconnect();
    olga.edit({ mine: note("mine", { text: "written offline" }), d: { text: "on something newer" } });
    olga.type("a", "second, offline");
    const restoreId = randomUUID();
    await restore(id, t.editor, restoreId);
    await olga.connect(api);
    expect(olga.joinedRestored).toMatchObject({ id: restoreId, by: "Asha" });
    await olga.allSaved();
    const board = await boardInDatabase(api, t.boardId);
    await asha.shows(board);
    await olga.shows(board);
    expect(Object.keys(board).sort()).toEqual(["a", "b", "c", "mine"]);
    expect(board.mine!.text).toBe("written offline");
    // Restored and typed words are both there, and neither is inside the other.
    expect(board.a!.text).toContain("first");
    expect(board.a!.text).toContain(", offline");
    expect(board.b).toEqual(then.b);
    expect(olga.closedWith).toBeUndefined();
  });

  it("a tab from before restores existed is stopped at once, may finish sending, and has to load the board again", async () => {
    const { id, then } = await changedBoard();
    const old = await connected(api, t.boardId, t.owner, false);
    await restore(id);
    await old.shows(then);
    // To such a tab, any other message would look like a new connection.
    expect(old.restores).toEqual([]);
    expect(old.role).toBe("VIEWER");
    await edit(old, { still: note("still") });
    expect(await boardInDatabase(api, t.boardId)).toHaveProperty("still");
    expect(old.closedWith).toBeUndefined();
    await old.isClosed(CLOSE.conflict);
    // With an empty copy, it is as good as a new one.
    const fresh = await connected(api, t.boardId, t.owner, false);
    await new Promise((done) => setTimeout(done, 1500));
    expect([fresh.role, fresh.closedWith]).toEqual(["OWNER", undefined]);
    await edit(fresh, { more: note("more") });
    expect(await boardInDatabase(api, t.boardId)).toHaveProperty("more");
  });

  it("the same for one that was offline, or on another server, and what it had made is saved", async () => {
    const { asha, id } = await changedBoard();
    const other = await another({ syncEveryMs: 50 });
    const away = await connected(api, t.boardId, t.owner, false);
    const elsewhere = await connected(other, t.boardId, t.owner, false);
    await away.shows(asha.objects);
    await away.disconnect();
    away.edit({ mine: note("mine", { text: "written offline" }) });
    await restore(id);
    await elsewhere.isClosed(CLOSE.conflict);
    await away.connect(api);
    await away.isClosed(CLOSE.conflict);
    expect(away.role).toBe("VIEWER");
    expect((await boardInDatabase(api, t.boardId)).mine!.text).toBe("written offline");
    expect(asha.closedWith).toBeUndefined();
  });
});

describe("a browser still can't", () => {
  const unmark = (tab: Tab, id: string, session?: number) =>
    change(tab, (doc) => {
      const shared = doc.getMap<any>("objects").get(id);
      for (const field of [...shared.keys()]) if (field.startsWith("deletedBy:")) shared.delete(field);
    }, session);

  it("take back someone else's deletion, before or after a restore, or in the name of the restore", async () => {
    const { asha, id } = await changedBoard();
    const olga = await connected(api, t.boardId, t.owner);
    olga.send(unmark(olga, "b"));
    await olga.isClosed(CLOSE.forged);

    // The restore deletes `d`. Its session belongs to the person who restored, so nobody else can undo that.
    await restore(id, t.editor);
    await expect.poll(() => asha.objects.d).toBeUndefined();
    const again = await connected(api, t.boardId, t.owner);
    again.send(unmark(again, "d"));
    await again.isClosed(CLOSE.forged);
    const session = [...again.doc.getMap<any>("objects").get("d").keys()].find((field: string) => field.startsWith("deletedBy:")).slice(10);
    const third = await connected(api, t.boardId, t.owner);
    third.send(change(third, (doc) => doc.getMap<any>("objects").get("a").set("x", 9), Number(session)));
    await third.isClosed(CLOSE.forged);
    expect(await boardInDatabase(api, t.boardId)).toEqual(asha.objects);
  });
});

describe("permissions", () => {
  it("everyone gets exactly what their role allows", async () => {
    const { id, now } = await changedBoard();
    const post = { id: randomUUID(), name: "x" };
    const asks = (token?: string) =>
      Promise.all([
        api.call("GET", path(), token),
        api.call("GET", `${path()}/${id}`, token),
      ]).then(async (reads) => [
        ...reads,
        await api.call("POST", path(), token, { ...post, id: randomUUID() }),
        await api.call("DELETE", `${path()}/${id}`, token),
        await api.call("POST", `${path()}/${id}/restore`, token, { restoreId: randomUUID() }),
      ].map(({ status }) => status));
    expect(await asks()).toEqual([401, 401, 401, 401, 401]);
    expect(await asks(t.outsider.token)).toEqual([404, 404, 404, 404, 404]);
    expect(await asks(t.viewer.token)).toEqual([403, 403, 403, 403, 403]);
    expect(await asks(t.commenter.token)).toEqual([200, 200, 403, 403, 403]);
    expect(await boardInDatabase(api, t.boardId)).toEqual(now);
    expect(await list()).toHaveLength(1);
    expect(await asks(t.editor.token)).toEqual([200, 200, 201, 403, 200]);
    expect(await asks(t.owner.token)).toEqual([200, 200, 201, 204, 404]);
  });

  it("a role that is taken away while the request waits counts", async () => {
    const { asha, id, now } = await changedBoard();
    const real = api.db.$transaction.bind(api.db);
    vi.spyOn(api.db, "$transaction").mockImplementationOnce((async (...args: Parameters<typeof real>) => {
      await api.db.boardMember.updateMany({ where: { boardId: t.boardId, userId: t.editor.id }, data: { role: "VIEWER" } });
      return real(...args);
    }) as never);
    expect((await restore(id)).status).toBe(403);
    expect(await boardInDatabase(api, t.boardId)).toEqual(now);
    expect(await list()).toHaveLength(1);
    expect(asha.closedWith).toBeUndefined();
  });

  it("a version of another board can't be read, restored or deleted, and IDs can't be reused", async () => {
    const { id, now } = await changedBoard();
    const mine = t.boardId;
    t = { ...(await setupBoard(api)) };
    expect((await api.call("GET", `${path()}/${id}`, t.owner.token)).status).toBe(404);
    expect((await restore(id, t.owner)).status).toBe(404);
    expect((await api.call("DELETE", `${path()}/${id}`, t.owner.token)).status).toBe(404);
    expect((await api.call("POST", path(), t.owner.token, { id })).status).toBe(409);
    const own = await save();
    const asha = await connected(api, t.boardId, t.editor);
    await edit(asha, { n: note("n") });
    expect((await restore(own, t.owner, id)).status).toBe(409);
    expect(asha.objects).toHaveProperty("n");
    expect(await boardInDatabase(api, mine)).toEqual(now);
  });

  it("nonsense is refused", async () => {
    const id = await save();
    for (const body of [{}, { id: "x" }, { id: randomUUID(), name: "x".repeat(81) }]) expect((await api.call("POST", path(), t.editor.token, body)).status).toBe(400);
    expect((await api.call("POST", `${path()}/${id}/restore`, t.editor.token, { restoreId: "x" })).status).toBe(400);
    expect((await api.call("DELETE", `${path()}/${randomUUID()}`, t.owner.token)).status).toBe(404);
  });
});

describe("when something fails", () => {
  /** Makes PostgreSQL itself refuse new rows of this board in a table. Returns how to stop that. */
  async function failInserts(table: string) {
    const name = `fail_${t.boardId.replaceAll("-", "")}`;
    await api.db.$executeRawUnsafe(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."boardId" = '${t.boardId}' THEN RAISE EXCEPTION 'disk full'; END IF; RETURN NEW; END $$`);
    await api.db.$executeRawUnsafe(`CREATE TRIGGER ${name} BEFORE INSERT ON "${table}" FOR EACH ROW EXECUTE FUNCTION ${name}()`);
    return () => api.db.$executeRawUnsafe(`DROP FUNCTION ${name}() CASCADE`);
  }

  it.each(["BoardVersion", "BoardSession", "BoardUpdate"])("storing in %s: the board and every version stay as they were, and it works later", async (table) => {
    const { asha, id, then, now } = await changedBoard();
    const [versions, rows] = [await versionsInDatabase(), await savedRows(api, t.boardId)];
    const restoreId = randomUUID();
    const repair = await failInserts(table);
    try {
      const { status, body } = await restore(id, t.editor, restoreId);
      expect(status).toBe(503);
      expect(body.error).not.toContain("disk");
    } finally {
      await repair();
    }
    expect(await versionsInDatabase()).toEqual(versions);
    expect(await savedRows(api, t.boardId)).toBe(rows);
    expect(await boardInDatabase(api, t.boardId)).toEqual(now);
    expect(asha.objects).toEqual(now);
    expect(asha.restores).toEqual([]);
    // Nobody was disconnected, editing goes on, and the same request succeeds.
    expect(asha.closedWith).toBeUndefined();
    await edit(asha, { a: { z: 8 } });
    expect((await restore(id, t.editor, restoreId)).body.beforeId).toBe(restoreId);
    await asha.shows(then);
  });

  it("the database is too slow: it is tried once, nothing changes, and what others do meanwhile is saved", async () => {
    const { asha, id, now } = await changedBoard();
    const olga = await connected(api, t.boardId, t.owner);
    const versions = await versionsInDatabase();
    const name = `slow_${t.boardId.replaceAll("-", "")}`;
    await api.db.$executeRawUnsafe(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."boardId" = '${t.boardId}' THEN PERFORM pg_sleep(11); END IF; RETURN NEW; END $$`);
    await api.db.$executeRawUnsafe(`CREATE TRIGGER ${name} BEFORE INSERT ON "BoardVersion" FOR EACH ROW EXECUTE FUNCTION ${name}()`);
    const transactions = vi.spyOn(api.db, "$transaction");
    try {
      const restoring = restore(id);
      await new Promise((done) => setTimeout(done, 300));
      olga.edit({ meanwhile: note("meanwhile") });
      const { status, body } = await restoring;
      expect(status).toBe(503);
      expect(body.error).toContain("the board wasn't changed");
      await olga.allSaved();
      // One for the restore and one for Olga's edit.
      expect(transactions).toHaveBeenCalledTimes(2);
    } finally {
      await api.db.$executeRawUnsafe(`DROP FUNCTION ${name}() CASCADE`);
    }
    expect([asha.closedWith, olga.closedWith]).toEqual([undefined, undefined]);
    expect(await versionsInDatabase()).toEqual(versions);
    expect(await boardInDatabase(api, t.boardId)).toEqual({ ...now, meanwhile: note("meanwhile") });
    await asha.shows({ ...now, meanwhile: note("meanwhile") });
  }, 30_000);

  it("another server saves something at the same moment: refused, and nothing is missing", async () => {
    const { asha, id, now } = await changedBoard();
    const olga = await connected(await another(), t.boardId, t.owner);
    const real = api.db.$transaction.bind(api.db);
    vi.spyOn(api.db, "$transaction").mockImplementationOnce((async (...args: Parameters<typeof real>) => {
      await edit(olga, { new: note("new") });
      return real(...args);
    }) as never);
    const { status, body } = await restore(id);
    expect(status).toBe(409);
    expect(body.error).toContain("Nothing was restored");
    expect(await list()).toHaveLength(1);
    expect(await boardInDatabase(api, t.boardId)).toEqual({ ...now, new: note("new") });
    await asha.shows({ ...now, new: note("new") });
    expect((await restore(id)).status).toBe(200);
  });

  it("the connection breaks right after it was saved: it isn't done twice", async () => {
    const { id, then, now } = await changedBoard();
    const real = api.db.$transaction.bind(api.db);
    vi.spyOn(api.db, "$transaction").mockImplementationOnce((async (...args: Parameters<typeof real>) => {
      await real(...args);
      throw new Error("Connection lost");
    }) as never);
    const restoreId = randomUUID();
    const { status, body } = await restore(id, t.editor, restoreId);
    expect([status, body.beforeId]).toEqual([200, restoreId]);
    expect(await boardInDatabase(api, t.boardId)).toEqual(then);
    expect((await list()).filter(({ kind }) => kind === "BEFORE_RESTORE")).toHaveLength(1);
    expect(asObjects(await objectsOf(restoreId))).toEqual(now);
  });

  it("an automatic version can't be stored: people don't notice, and it is made later", async () => {
    const quick = await another({ versionEveryMs: 0 });
    const repair = await failInserts("BoardVersion");
    const asha = await connected(quick, t.boardId, t.editor);
    try {
      for (let i = 0; i < 5; i++) await edit(asha, { [`n${i}`]: note(`n${i}`) });
    } finally {
      await repair();
    }
    expect(asha.closedWith).toBeUndefined();
    expect(await list()).toEqual([]);
    expect(Object.keys(await boardInDatabase(api, t.boardId))).toHaveLength(5);
    const later = await another({ versionEveryMs: 0 });
    await connected(later, t.boardId, t.viewer);
    await expect.poll(async () => (await list())[0]).toMatchObject({ objectCount: 5 });
  });

  it("a damaged version is refused, and neither the board nor the others suffer", async () => {
    const { asha, id, now } = await changedBoard();
    const good = await save("Good");
    const { state } = (await api.db.boardVersion.findUnique({ where: { id } }))!;
    const flipped = new Uint8Array(state);
    flipped[flipped.length - 5]! ^= 1;
    const forged = new Uint8Array(Buffer.concat([state.subarray(0, 32), gzipSync("[]")]));
    const { state: others } = (await api.db.boardVersion.findUnique({ where: { id: good } }))!;
    for (const bad of [flipped, forged, new Uint8Array(others), new Uint8Array(), new Uint8Array(state.subarray(0, 40))]) {
      await api.db.boardVersion.update({ where: { id }, data: { state: bad } });
      expect((await api.call("GET", `${path()}/${id}`, t.owner.token)).status).toBe(422);
      expect((await restore(id)).status).toBe(422);
    }
    expect(await boardInDatabase(api, t.boardId)).toEqual(now);
    expect(asha.closedWith).toBeUndefined();
    expect((await list()).map((version) => version.id)).toEqual([good, id]);
    expect(await objectsOf(good)).toHaveLength(3);
  });

  it("a version that the board can't store is refused, and nothing of it stays behind, not even in memory", async () => {
    const { asha, id, now } = await changedBoard();
    const row = (await api.db.boardVersion.findUnique({ where: { id } }))!;
    const data = gzipSync(JSON.stringify([note("a", { x: 5e9 }), note("b", { text: "half done" })]));
    const digest = createHash("sha256").update(`${row.boardId}:${id}:`).update(data).digest();
    await api.db.boardVersion.update({ where: { id }, data: { state: new Uint8Array(Buffer.concat([digest, data])) } });
    const rows = await savedRows(api, t.boardId);
    expect((await restore(id)).status).toBe(422);
    expect(await savedRows(api, t.boardId)).toBe(rows);
    expect(await list()).toHaveLength(1);
    expect(asha.closedWith).toBeUndefined();
    // The server goes on with the board as it is saved.
    const olga = await connected(api, t.boardId, t.owner);
    await olga.shows(now);
    await edit(asha, { a: { z: 7 } });
    await olga.shows(asha.objects);
    expect(await boardInDatabase(api, t.boardId)).toEqual({ ...now, a: { ...now.a, z: 7 } });
  });

  it("the server stops during a restore: it is finished or hasn't happened", async () => {
    const { id, then, now } = await changedBoard();
    const server = await start();
    const restoring = restore(id, t.editor, randomUUID(), server).catch(() => null);
    await new Promise((done) => setTimeout(done, 25));
    await server.stop();
    const answer = await restoring;
    const [board, before] = [await boardInDatabase(api, t.boardId), (await list()).filter(({ kind }) => kind === "BEFORE_RESTORE").length];
    expect([[then, 1], [now, 0]]).toContainEqual([board, before]);
    if (answer?.status === 200) expect(before).toBe(1);
  });

  it("the board is deleted: its versions go too", async () => {
    await changedBoard();
    expect((await api.call("DELETE", `/boards/${t.boardId}`, t.owner.token)).status).toBe(204);
    expect(await versionsInDatabase()).toEqual([]);
  });
});

it("a board with 2,000 objects can be saved, changed and restored", async () => {
  const objects: CanvasObject[] = Array.from({ length: 2000 }, (_, i) => note(randomUUID(), { x: i * 10, text: `Note ${i}`, z: i }));
  const asha = openTab(t.boardId, t.editor.token);
  importObjects(asha.doc, objects);
  await asha.connect(api);
  await asha.allSaved();
  const id = await save("Large");
  await edit(asha, Object.fromEntries(objects.map((o, i) => [o.id, i % 2 ? null : { x: -1, y: -1, text: "changed" }])));
  expect((await restore(id)).body).toMatchObject({ changed: 1000, removed: 0, returned: 1000 });
  await asha.shows(asObjects(objects));
  expect(await boardInDatabase(api, t.boardId)).toEqual(asObjects(objects));
});

it("a restore that is too large is refused before anything happens, and nobody is disconnected", async () => {
  const half = (prefix: string) => Object.fromEntries(Array.from({ length: RESTORE_LIMIT / 2 }, (_, i) => [`${prefix}${i}`, note(`${prefix}${i}`)]));
  const asha = await connected(api, t.boardId, t.editor);
  await edit(asha, half("a"));
  const id = await save("Half");
  await edit(asha, Object.fromEntries(Object.keys(half("a")).map((key) => [key, null])));
  await edit(asha, half("b"));
  await edit(asha, { extra: note("extra") });
  const [versions, rows, now] = [await versionsInDatabase(), await savedRows(api, t.boardId), await boardInDatabase(api, t.boardId)];
  // Each is below the limit, but the work is for both together.
  const { status, body } = await restore(id);
  expect(status).toBe(413);
  expect(body.error).toMatch(/3,001 different objects.*limit is 3,000.*Nothing was changed/);
  // The size on record is enough to refuse, without unpacking it.
  await api.db.boardVersion.update({ where: { id }, data: { objectCount: RESTORE_LIMIT + 1 } });
  expect((await restore(id)).status).toBe(413);
  await api.db.boardVersion.update({ where: { id }, data: { objectCount: RESTORE_LIMIT / 2 } });
  expect(await versionsInDatabase()).toEqual(versions);
  expect(await savedRows(api, t.boardId)).toBe(rows);
  expect(await boardInDatabase(api, t.boardId)).toEqual(now);
  expect(asha.closedWith).toBeUndefined();
  // Exactly at the limit it works.
  await edit(asha, { extra: null });
  expect((await restore(id)).body).toMatchObject({ removed: RESTORE_LIMIT / 2, returned: RESTORE_LIMIT / 2 });
  await asha.shows(half("a"));
}, 60_000);
