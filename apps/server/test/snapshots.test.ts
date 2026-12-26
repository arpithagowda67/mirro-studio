import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { pino } from "pino";
import * as Y from "yjs";
import { CLOSE, importObjects, readObjects, type CanvasObject } from "@mirro/board";
import { loadBoard, saveSnapshot, UnknownEdits } from "../src/live/storage.ts";
import { startApi, testUrl, type TestApi } from "./helpers.ts";
import { boardInDatabase, change, connected, note, openTab, savedRows, setupBoard } from "./live-helpers.ts";

// A board is stored as a snapshot plus the edits since. The same board has to come out, whatever happens.

/** Small, so that a few edits are enough for a snapshot. */
const EVERY = 10;
const start = (snapshotEvery = EVERY) => startApi(testUrl, undefined, { snapshotEvery }, { ENABLE_EVAL_API: "true" });

let api: TestApi;
let t: Awaited<ReturnType<typeof setupBoard>>;
const servers = new Set<TestApi>();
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

/** Another server, with nothing in memory, like after a restart. */
async function restarted(snapshotEvery = EVERY) {
  const server = await start(snapshotEvery);
  servers.add(server);
  return server;
}
const snapshots = () => api.db.boardSnapshot.findMany({ where: { boardId: t.boardId }, orderBy: { lastUpdateId: "asc" } });
const countSnapshots = () => api.db.boardSnapshot.count({ where: { boardId: t.boardId } });
const firstRow = async () => (await api.db.boardUpdate.findFirst({ where: { boardId: t.boardId }, orderBy: { id: "asc" } }))?.id;

/** The board as a new server shows it to someone who has nothing yet. */
async function afterRestart(snapshotEvery?: number) {
  const tab = await connected(await restarted(snapshotEvery), t.boardId, t.viewer);
  // The document follows right after the server has let us in.
  await expect.poll(() => tab.doc.store.clients.size).toBeGreaterThan(0);
  return tab;
}
/** Everything in the document, also what isn't on the board: marks, edit counts and deleted objects. */
const contents = (doc: Y.Doc) => ({ objects: doc.getMap("objects").toJSON(), edits: doc.getMap("edits").toJSON() });

type Tab = Awaited<ReturnType<typeof connected>>;
/** Edits until exactly `count` more updates are saved, one after another. */
async function editMany(tab: Tab, count: number, name = "n") {
  const target = tab.sent + count;
  for (let i = 0; tab.sent < target; i++) {
    // Creating takes two updates, a move one.
    const create = i === 0 || (i % 3 === 0 && target - tab.sent >= 2);
    tab.edit(create ? { [`${name}${i}`]: note(`${name}${i}`, { z: i, text: `${name} ${i}` }) } : { [`${name}0`]: { x: i, y: i } });
    await expect.poll(() => tab.saved, { interval: 3, timeout: 10_000 }).toBe(tab.sent);
  }
  expect(tab.sent).toBe(target);
}
/** Edits until there are two more snapshots than at first, waiting for each. */
async function snapshotTwice(tab: Tab) {
  for (const count of [1, 2]) {
    await editMany(tab, EVERY, `s${count}-`);
    await expect.poll(countSnapshots).toBe(count);
  }
}
/** Leaves a board with that many snapshots behind and a few edits since. The server has finished everything. */
async function leaveBoard(count: 1 | 2) {
  const server = await start();
  const asha = await connected(server, t.boardId, t.editor);
  if (count === 2) await snapshotTwice(asha);
  else await editMany(asha, EVERY);
  await expect.poll(countSnapshots).toBe(count);
  await editMany(asha, 4, "since");
  await server.stop();
  return asha;
}
async function damage(id: string, how: (state: Uint8Array) => Uint8Array) {
  const { state } = await api.db.boardSnapshot.findUniqueOrThrow({ where: { id } });
  await api.db.boardSnapshot.update({ where: { id }, data: { state: new Uint8Array(how(state)) } });
}
const flipByte = (state: Uint8Array) => state.map((byte, i) => (i === state.length >> 1 ? byte ^ 1 : byte));

describe("a snapshot", () => {
  it("gives back exactly the same document, including deleted objects, marks and edit counts", async () => {
    const [asha, olga] = await Promise.all([connected(api, t.boardId, t.editor), connected(api, t.boardId, t.owner)]);
    asha.edit({ a: note("a", { text: "Zoë 😀" }), b: note("b"), gone: note("gone", { text: "old" }), f: note("f", { type: "frame" }) });
    await asha.allSaved();
    await expect.poll(() => olga.text("a")).toBe("Zoë 😀");
    olga.type("a", "Zoë 😀 ನಮಸ್ಕಾರ");
    olga.edit({ gone: null });
    asha.edit({ mine: note("mine") });
    asha.history.undo();
    await Promise.all([asha.allSaved(), olga.allSaved()]);
    const before = await boardInDatabase(api, t.boardId);
    await editMany(asha, EVERY);
    await expect.poll(countSnapshots).toBe(1);
    for (const id of ["a", "b", "f"]) expect((await boardInDatabase(api, t.boardId))[id]).toEqual(before[id]);

    await expect.poll(() => contents(olga.doc)).toEqual(contents(asha.doc));
    const newcomer = await afterRestart();
    expect(contents(newcomer.doc)).toEqual(contents(asha.doc));
    expect(newcomer.objects).toEqual(await boardInDatabase(api, t.boardId));
    expect(newcomer.objects).not.toHaveProperty("gone");
    expect(newcomer.objects).not.toHaveProperty("mine");
  });

  it("is only made after enough edits, and each edit is removed only once two snapshots have it", async () => {
    const asha = await connected(api, t.boardId, t.editor);
    await editMany(asha, EVERY - 1);
    const first = await firstRow();
    expect(await countSnapshots()).toBe(0);
    asha.edit({ n0: { x: 100 } });
    await expect.poll(countSnapshots).toBe(1);
    // Nothing may be removed yet: there is no second snapshot to fall back on.
    await asha.allSaved();
    expect([await savedRows(api, t.boardId), await firstRow()]).toEqual([EVERY, first]);
    const [one] = await snapshots();

    await editMany(asha, EVERY, "m");
    await expect.poll(countSnapshots).toBe(2);
    await expect.poll(() => savedRows(api, t.boardId)).toBe(EVERY);
    // Everything after the older of the two is still there.
    expect(await firstRow()).toBeGreaterThan(one!.lastUpdateId);
    expect((await snapshots())[0]!.id).toBe(one!.id);
  });

  it("repeated many times, keeps two snapshots and few edits, and never changes the board", async () => {
    const asha = await connected(api, t.boardId, t.editor);
    for (let round = 0; round < 8; round++) {
      await editMany(asha, EVERY + round, `r${round}-`);
      if (round % 3 === 2) asha.edit({ [`r${round}-0`]: null });
      await asha.allSaved();
      expect(await boardInDatabase(api, t.boardId)).toEqual(asha.objects);
      // Edits don't wait for snapshots, so on a busy computer the snapshots need a moment to catch up.
      await expect.poll(async () => {
        asha.edit({ [`r${round}-1`]: note(`r${round}-1`, { x: asha.sent }) });
        await asha.allSaved();
        const lastUpdateId = (await snapshots()).at(-1)?.lastUpdateId ?? 0n;
        return api.db.boardUpdate.count({ where: { boardId: t.boardId, id: { gt: lastUpdateId } } });
      }).toBeLessThan(EVERY);
    }
    await expect.poll(countSnapshots).toBe(2);
    expect(await savedRows(api, t.boardId)).toBeLessThan(5 * EVERY);
    // Restarting again and again doesn't either.
    for (let i = 0; i < 3; i++) expect(contents((await afterRestart()).doc)).toEqual(contents(asha.doc));
  });

  it("is made when an old board with thousands of edits is opened, which then loads from it", async () => {
    // Made without a server: 1,000 objects, 4,000 updates.
    const doc = new Y.Doc();
    const updates: Uint8Array[] = [];
    doc.on("update", (update) => updates.push(update));
    const objects = Array.from({ length: 1000 }, (_, i): CanvasObject => note(`o${i}`, { z: i, text: `${i}` }));
    for (const object of objects) importObjects(doc, [object]);
    for (let i = 0; i < 3000; i++) doc.getMap<Y.Map<unknown>>("objects").get(`o${i % 1000}`)!.set("x", i);
    await api.db.boardSession.create({ data: { boardId: t.boardId, session: String(doc.clientID), userId: t.editor.id } });
    await api.db.boardUpdate.createMany({ data: updates.map((data) => ({ boardId: t.boardId, data: new Uint8Array(data) })) });

    const vik = await connected(api, t.boardId, t.viewer);
    await expect.poll(() => contents(vik.doc)).toEqual(contents(doc));
    await expect.poll(countSnapshots).toBe(1);
    expect(contents((await afterRestart()).doc)).toEqual(contents(doc));
    // Even without the edits, which shows that the snapshot has them all.
    await api.db.boardUpdate.deleteMany({ where: { boardId: t.boardId } });
    expect(contents((await afterRestart()).doc)).toEqual(contents(doc));
  });
});

describe("while people work", () => {
  it("canvas and API edits go on, and nothing confirmed is lost", async () => {
    const roles = [t.owner, t.editor, t.editor, t.owner];
    const tabs = await Promise.all(roles.map((user) => connected(api, t.boardId, user)));
    const confirmed: string[] = [];
    await Promise.all([
      ...tabs.map(async (tab, who) => {
        for (let i = 0; i < 60; i++) {
          const id = `t${who}-${i}`;
          tab.edit({ [id]: note(id, { text: id }) });
          if (i % 7 === 0) await tab.allSaved();
          confirmed.push(id);
        }
        await tab.allSaved();
      }),
      ...roles.map(async ({ token }, who) => {
        for (let i = 0; i < 40; i++) {
          const res = await api.call("POST", `/boards/${t.boardId}/objects`, token, { type: "sticky", text: `api ${who} ${i}` });
          expect(res.status).toBe(201);
          confirmed.push(res.body.id);
          const patched = await api.call("PATCH", `/boards/${t.boardId}/objects/${res.body.id}`, token, { x: i + 1 });
          expect(patched.body.x).toBe(i + 1);
        }
      }),
    ]);
    expect(confirmed).toHaveLength(400);
    // There are three for a moment, until the oldest is removed.
    await expect.poll(countSnapshots).toBe(2);
    const stored = await boardInDatabase(api, t.boardId);
    expect(Object.keys(stored).sort()).toEqual([...confirmed].sort());
    for (const tab of tabs) await tab.shows(stored);
    expect(tabs.map((tab) => tab.closedWith)).toEqual([undefined, undefined, undefined, undefined]);
    expect((await afterRestart()).objects).toEqual(stored);
  });

  it("edits that arrive in the middle of one are saved without waiting for it, and aren't taken for part of it", async () => {
    // A server of its own, because others may be making snapshots of the boards of earlier tests.
    const server = await restarted();
    const [asha, vik] = await Promise.all([connected(server, t.boardId, t.editor), connected(server, t.boardId, t.viewer)]);
    await editMany(asha, EVERY - 1);
    // Holds the transaction of the snapshot, which is the second one from here.
    const real = server.db.$transaction.bind(server.db) as (...args: unknown[]) => Promise<unknown>;
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const spy = vi.spyOn(server.db, "$transaction");
    spy.mockImplementationOnce(real as never).mockImplementationOnce((async (...args: unknown[]) => {
      await held;
      return real(...args);
    }) as never);
    asha.edit({ n0: { color: "pink" } });
    await expect.poll(() => spy.mock.calls.length).toBe(2);
    asha.edit({ during: note("during") });
    const { status, body } = await server.call("POST", `/boards/${t.boardId}/objects`, t.owner.token, { type: "rect" });
    expect(status).toBe(201);
    await asha.allSaved();
    await expect.poll(() => Object.keys(vik.objects)).toEqual(expect.arrayContaining(["during", body.id]));
    expect(await countSnapshots()).toBe(0);
    release();
    await expect.poll(countSnapshots).toBe(1);
    const [snapshot] = await snapshots();
    expect(await api.db.boardUpdate.count({ where: { boardId: t.boardId, id: { gt: snapshot!.lastUpdateId } } })).toBe(3);
    const restored = await afterRestart();
    expect(restored.objects).toHaveProperty("during");
    expect(restored.objects).toEqual(await boardInDatabase(api, t.boardId));
    // And the count of edits since goes on from there.
    await editMany(asha, EVERY - 3, "m");
    await expect.poll(countSnapshots).toBe(2);
  });

  it("a server that stops in the middle of one finishes it", async () => {
    const server = await start();
    const asha = await connected(server, t.boardId, t.editor);
    await editMany(asha, EVERY);
    await server.stop();
    expect(await countSnapshots()).toBe(1);
    expect(contents((await afterRestart()).doc)).toEqual(contents(asha.doc));
  });

  it("someone who was offline over two snapshots and a restart keeps their edits, and Delete still wins", async () => {
    const [asha, olga] = await Promise.all([connected(api, t.boardId, t.editor), connected(api, t.boardId, t.owner)]);
    asha.edit({ a: note("a", { text: "one two" }), b: note("b") });
    await asha.allSaved();
    await olga.shows(asha.objects);
    await asha.disconnect();
    asha.type("a", "one and two");
    asha.edit({ b: { color: "pink" }, new: note("new") });
    olga.type("a", "one two three");
    olga.edit({ b: null });
    await snapshotTwice(olga);
    await olga.disconnect();

    const server = await restarted();
    await asha.connect(server);
    await asha.allSaved();
    await olga.connect(server);
    await expect.poll(() => olga.text("a")).toBe("one and two three");
    expect(olga.objects).toHaveProperty("new");
    expect(olga.objects).not.toHaveProperty("b");
    // Nobody else can bring it back, and its deleter still can, although the edits were compacted.
    const stolen = change(asha, (doc) => doc.getMap<Y.Map<unknown>>("objects").get("b")!.delete(`deletedBy:${olga.doc.clientID}`));
    asha.send(stolen);
    await asha.isClosed(CLOSE.forged);
    while (!olga.objects.b && olga.history.canUndo()) olga.history.undo();
    await olga.allSaved();
    expect((await boardInDatabase(api, t.boardId)).b).toMatchObject({ color: "pink" });
  });

  it("roles still count", async () => {
    const [asha, vik] = await Promise.all([connected(api, t.boardId, t.editor), connected(api, t.boardId, t.viewer)]);
    await snapshotTwice(asha);
    const before = await boardInDatabase(api, t.boardId);
    vik.edit({ x: note("x") });
    await vik.isClosed(CLOSE.readOnly);
    const server = await restarted();
    await expect(openTab(t.boardId, t.outsider.token).connect(server)).rejects.toThrow(String(CLOSE.noAccess));
    expect(await boardInDatabase(api, t.boardId)).toEqual(before);
  });
});

describe("when the database fails", () => {
  type Transaction = (...args: unknown[]) => Promise<unknown>;
  /** Lets the edit through that makes a snapshot due, and then fails `count` transactions. */
  function failAfterEdit(server: TestApi, count: number, when: "before" | "during" | "after") {
    const real = server.db.$transaction.bind(server.db) as Transaction;
    const spy = vi.spyOn(server.db, "$transaction").mockImplementationOnce(real as never);
    for (let i = 0; i < count; i++) {
      spy.mockImplementationOnce((async (work: unknown, options: unknown) => {
        if (when === "after") await real(work, options);
        if (when === "during") {
          // Everything is done and then taken back.
          return real(async (tx: unknown) => {
            await (work as (tx: unknown) => Promise<unknown>)(tx);
            throw new Error("Connection to the database lost");
          }, options);
        }
        throw new Error("Connection to the database lost");
      }) as never);
    }
    return spy;
  }

  it.each(["before", "during", "after"] as const)("%s the snapshot is stored: nobody notices, and nothing is lost", async (when) => {
    // A server of its own, because others may be making snapshots of the boards of earlier tests.
    const server = await restarted();
    const [asha, vik] = await Promise.all([connected(server, t.boardId, t.editor), connected(server, t.boardId, t.viewer)]);
    await editMany(asha, EVERY - 1);
    const spy = failAfterEdit(server, 1, when);
    asha.edit({ n0: { color: "pink" } });
    await expect.poll(() => spy.mock.calls.length).toBe(2);
    asha.edit({ n0: { color: "green" } });
    await asha.allSaved();
    spy.mockRestore();
    expect(await countSnapshots()).toBe(when === "after" ? 1 : 0);
    expect(await savedRows(api, t.boardId)).toBe(EVERY + 1);
    await vik.shows(asha.objects);
    expect([asha.closedWith, vik.closedWith]).toEqual([undefined, undefined]);
    // A new server makes up for it.
    expect((await afterRestart()).objects).toEqual(asha.objects);
    await expect.poll(countSnapshots).toBeGreaterThan(0);
    expect(await boardInDatabase(api, t.boardId)).toEqual(asha.objects);
  });

  it("while removing old edits: they stay, and are removed the next time", async () => {
    const server = await restarted();
    const asha = await connected(server, t.boardId, t.editor);
    await editMany(asha, EVERY);
    await expect.poll(countSnapshots).toBe(1);
    const real = server.db.$transaction.bind(server.db) as Transaction;
    const spy = vi.spyOn(server.db, "$transaction").mockImplementation((async (work: unknown, options: unknown) => {
      if (Array.isArray(work)) throw new Error("Connection to the database lost");
      return real(work, options);
    }) as never);
    await editMany(asha, EVERY, "m");
    await expect.poll(countSnapshots).toBe(2);
    await expect.poll(() => spy.mock.calls.some(([work]) => Array.isArray(work))).toBe(true);
    spy.mockRestore();
    expect(await savedRows(api, t.boardId)).toBe(2 * EVERY);
    expect(await boardInDatabase(api, t.boardId)).toEqual(asha.objects);
    const other = await connected(await restarted(1), t.boardId, t.editor);
    other.edit({ more: note("more") });
    await other.allSaved();
    await expect.poll(() => savedRows(api, t.boardId)).toBeLessThan(2 * EVERY);
    expect(await boardInDatabase(api, t.boardId)).toEqual(other.objects);
  });

  it("an edit saved by another server is never covered up by a snapshot that lacks it", async () => {
    const asha = await connected(api, t.boardId, t.editor);
    await editMany(asha, EVERY - 1);
    const other = await connected(await restarted(1000), t.boardId, t.owner);
    other.edit({ theirs: note("theirs") });
    await other.allSaved();
    asha.edit({ mine: note("mine") });
    await asha.allSaved();
    // Before saving, this server took in the other's edit, so the snapshot has both.
    await expect.poll(countSnapshots).toBe(1);
    const [snapshot] = await snapshots();
    const alone = new Y.Doc();
    Y.applyUpdate(alone, snapshot!.state.subarray(32));
    expect(readObjects(alone)).toMatchObject({ theirs: {}, mine: {} });
    const everything = (await afterRestart()).objects;
    expect(everything).toHaveProperty("theirs");
    expect(everything).toHaveProperty("mine");
  });

  it("and if a server somehow doesn't know an edit, it can't make a snapshot", async () => {
    const asha = await connected(api, t.boardId, t.editor);
    await editMany(asha, 4);
    const board = await loadBoard(api.db, t.boardId, pino({ level: "silent" }));
    await expect(saveSnapshot(api.db, t.boardId, { ...board, tail: board.tail - 1 })).rejects.toThrow(UnknownEdits);
    expect(await countSnapshots()).toBe(0);
    await saveSnapshot(api.db, t.boardId, board);
    expect(await countSnapshots()).toBe(1);
  });
});

describe("a damaged snapshot", () => {
  const HARM: [string, (state: Uint8Array) => Uint8Array][] = [
    ["one changed bit", flipByte],
    ["cut short", (state) => state.slice(0, state.length - 7)],
    ["empty", () => new Uint8Array()],
    ["other bytes", (state) => state.map((_, i) => i % 251)],
  ];

  it.each(HARM)("(%s) isn't used: the one before and the edits since give the same board", async (_what, harm) => {
    const asha = await leaveBoard(2);
    const bad = (await snapshots()).at(-1)!;
    await damage(bad.id, harm);
    // Made anew right away, not only after more edits.
    expect(contents((await afterRestart()).doc)).toEqual(contents(asha.doc));
    await expect.poll(async () => (await snapshots()).map(({ id }) => id)).not.toContain(bad.id);
    expect(await countSnapshots()).toBe(2);
    expect(contents((await afterRestart()).doc)).toEqual(contents(asha.doc));
    expect(await boardInDatabase(api, t.boardId)).toEqual(asha.objects);
  });

  it("as the only one: all edits are still there", async () => {
    const asha = await leaveBoard(1);
    const bad = (await snapshots())[0]!.id;
    await damage(bad, flipByte);
    expect(contents((await afterRestart()).doc)).toEqual(contents(asha.doc));
    await expect.poll(async () => (await snapshots()).map(({ id }) => id)).not.toContain(bad);
    expect(await countSnapshots()).toBe(1);
    expect(await boardInDatabase(api, t.boardId)).toEqual(asha.objects);
  });

  it("from another board or position isn't taken for this one", async () => {
    const asha = await leaveBoard(2);
    const [older, newer] = await snapshots();
    await api.db.boardSnapshot.update({ where: { id: newer!.id }, data: { state: older!.state } });
    expect(contents((await afterRestart()).doc)).toEqual(contents(asha.doc));
  });

  it("no edits are removed while only one intact snapshot has them", async () => {
    const server = await restarted();
    const asha = await connected(server, t.boardId, t.editor);
    await editMany(asha, EVERY);
    await expect.poll(countSnapshots).toBe(1);
    await damage((await snapshots())[0]!.id, flipByte);
    await editMany(asha, EVERY, "m");
    await expect.poll(countSnapshots).toBe(2);
    await server.stop();
    servers.delete(server);
    expect(await savedRows(api, t.boardId)).toBe(2 * EVERY);
    expect(await boardInDatabase(api, t.boardId)).toEqual(asha.objects);
  });

  it("if none is left intact, the board doesn't open, rather than showing part of it, and nothing is overwritten", async () => {
    await leaveBoard(2);
    for (const { id } of await snapshots()) await damage(id, flipByte);
    const [rows, kept] = [await savedRows(api, t.boardId), await snapshots()];
    const server = await restarted();
    await expect(openTab(t.boardId, t.editor.token).connect(server)).rejects.toThrow(String(CLOSE.tryAgain));
    expect((await server.call("GET", `/boards/${t.boardId}/objects`, t.editor.token)).status).toBe(503);
    expect((await server.call("POST", `/boards/${t.boardId}/objects`, t.editor.token, { type: "sticky" })).status).toBe(503);
    expect([await savedRows(api, t.boardId), await snapshots()]).toEqual([rows, kept]);
  });
});

it("imports count too, and an old copy is still recognised after the edits were removed", async () => {
  const objects = Array.from({ length: 5 }, (_, i) => note(crypto.randomUUID(), { z: i }));
  const send = () => api.call("POST", `/boards/${t.boardId}/import`, t.editor.token, { objects });
  expect((await send()).body).toEqual({ added: 5, known: 0 });
  const asha = await connected(api, t.boardId, t.editor);
  asha.edit({ [objects[0]!.id]: null });
  await snapshotTwice(asha);
  expect((await send()).body).toEqual({ added: 0, known: 5 });
  expect(await boardInDatabase(api, t.boardId)).not.toHaveProperty(objects[0]!.id);
});

it("deleting a board deletes its snapshots", async () => {
  const asha = await connected(api, t.boardId, t.editor);
  await editMany(asha, EVERY);
  await expect.poll(countSnapshots).toBe(1);
  expect((await api.call("DELETE", `/boards/${t.boardId}`, t.owner.token)).status).toBe(204);
  expect(await countSnapshots()).toBe(0);
});
