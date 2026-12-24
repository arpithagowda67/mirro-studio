import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { writeChanges } from "@mirro/board";
import { startApi, type TestApi } from "./helpers.ts";
import { boardInDatabase, change, connected, note, openTab, savedRows, setupBoard, type Tab } from "./live-helpers.ts";

// Mallory may edit the board, even owns it, but uses a program that ignores the rules and sends
// whatever it likes. Asha uses the normal app.

const FORGED = 4410;
const CONFLICT = 4409;

let api: TestApi;
let people: Awaited<ReturnType<typeof setupBoard>>;
let boardId: string;
let asha: Tab;
let mallory: Tab;
beforeAll(async () => {
  api = await startApi();
});
afterAll(() => api.stop());
beforeEach(async () => {
  people = await setupBoard(api);
  boardId = people.boardId;
  [asha, mallory] = await Promise.all([connected(api, boardId, people.editor), connected(api, boardId, people.owner)]);
  // Asha deleted `n`, undid creating `u`, and `m` is still there.
  asha.edit({ n: note("n", { text: "secret plan" }) });
  asha.edit({ m: note("m") });
  asha.edit({ n: null });
  asha.edit({ u: note("u") });
  asha.history.undo();
  await asha.allSaved();
  await synced();
});
const synced = () =>
  expect.poll(() => Y.encodeStateVector(mallory.doc), { timeout: 10_000 }).toEqual(Y.encodeStateVector(asha.doc));

const objectsIn = (doc: Y.Doc) => doc.getMap<Y.Map<unknown>>("objects");
const countsIn = (doc: Y.Doc) => doc.getMap<Y.Map<number>>("edits");
const mark = () => `deletedBy:${asha.doc.clientID}`;

/** Checks that nothing was stored or shown, and that Asha can go on as if nothing had happened. */
async function nothingHappened(rows: number) {
  expect(await savedRows(api, boardId)).toBe(rows);
  expect(asha.closedWith).toBeUndefined();
  expect(asha.objects).toEqual({ m: note("m") });
  expect(await boardInDatabase(api, boardId)).toEqual({ m: note("m") });
  // Her own undo still brings the note back, and a redo still deletes it.
  const vik = await connected(api, boardId, people.viewer);
  asha.history.undo();
  await vik.shows({ m: note("m"), n: note("n", { text: "secret plan" }) });
  asha.history.redo();
  await vik.shows({ m: note("m") });
  await asha.allSaved();
}

type Forgery = [what: string, forge: (doc: Y.Doc) => void, asAsha?: boolean];
const forgeries: Forgery[] = [
  ["removes Asha's deletion mark", (doc) => objectsIn(doc).get("n")!.delete(mark())],
  ["overwrites it with false", (doc) => objectsIn(doc).get("n")!.set(mark(), false)],
  ["overwrites it with the same value", (doc) => objectsIn(doc).get("n")!.set(mark(), true)],
  [
    "removes it and puts it back",
    (doc) => {
      objectsIn(doc).get("n")!.delete(mark());
      objectsIn(doc).get("n")!.set(mark(), true);
    },
  ],
  [
    "swaps it for a mark of Mallory's own, to undo later",
    (doc) => {
      objectsIn(doc).get("n")!.delete(mark());
      objectsIn(doc).get("n")!.set(`deletedBy:${doc.clientID}`, true);
    },
  ],
  [
    "hides the removal among honest edits",
    (doc) => {
      writeChanges(doc, { m: { color: "pink" }, extra: note("extra") });
      objectsIn(doc).get("n")!.delete(mark());
    },
  ],
  ["removes it under Asha's session number", (doc) => objectsIn(doc).get("n")!.delete(mark()), true],
  ["overwrites it under Asha's session number", (doc) => objectsIn(doc).get("n")!.set(mark(), false), true],
  ["makes an ordinary edit under Asha's session number", (doc) => writeChanges(doc, { m: { x: 5 } }), true],
  // Nothing but the writer gives this one away.
  ["sets one field under Asha's session number", (doc) => objectsIn(doc).get("m")!.set("x", 5), true],
  ["deletes a note in Asha's name", (doc) => objectsIn(doc).get("m")!.set(mark(), true)],
  ["deletes a note in the name of nobody", (doc) => objectsIn(doc).get("m")!.set("deletedBy:nobody", true)],
  [
    "adds a note that Asha seems to have deleted",
    (doc) => objectsIn(doc).set("x", new Y.Map<unknown>([[mark(), true]])),
  ],
  ["changes Asha's edit count", (doc) => countsIn(doc).get("m")!.set(String(asha.doc.clientID), 99)],
  [
    "adds a note with an edit count for Asha",
    (doc) => countsIn(doc).set("x", new Y.Map([[String(asha.doc.clientID), 1]])),
  ],
  ["shows a note whose creation Asha undid", (doc) => objectsIn(doc).get("u")!.set("hiddenBy", false)],
  ["hides Asha's note in her name", (doc) => objectsIn(doc).get("m")!.set("hiddenBy", String(asha.doc.clientID))],
  ["hides Asha's note in Mallory's name", (doc) => objectsIn(doc).get("m")!.set("hiddenBy", String(doc.clientID))],
];

describe("a forged update is refused, also when it is sent again", () => {
  it.each(forgeries)("one that %s", async (_what, forge, asAsha) => {
    const rows = await savedRows(api, boardId);
    const update = change(mallory, forge, asAsha ? asha.doc.clientID : undefined);
    mallory.send(update);
    await mallory.isClosed(FORGED);
    for (let retry = 0; retry < 2; retry++) {
      await mallory.connect(api);
      mallory.send(update);
      await mallory.isClosed(FORGED);
      expect(mallory.saved).toBe(0);
    }
    await nothingHappened(rows);
  });

  it("one made with Yjs's own undo, tracking everyone's changes", async () => {
    // An undo manager that treats what arrives from others as its own work.
    const tab = openTab(boardId, people.owner.token);
    const undo = new Y.UndoManager(objectsIn(tab.doc), { trackedOrigins: new Set(["server"]), captureTimeout: 0 });
    await tab.connect(api);
    await tab.shows({ m: note("m") });
    asha.edit({ m: null });
    await tab.shows({});
    undo.undo();
    expect(tab.objects).toHaveProperty("m");
    await tab.isClosed(FORGED);
    expect(asha.objects).toEqual({});
    expect(await boardInDatabase(api, boardId)).toEqual({});
  });

  it("one that is part of what a browser sends on reconnecting", async () => {
    const rows = await savedRows(api, boardId);
    await mallory.disconnect();
    objectsIn(mallory.doc).get("n")!.delete(mark());
    expect(mallory.objects).toHaveProperty("n");
    for (let attempt = 0; attempt < 3; attempt++) {
      await mallory.connect(api);
      await mallory.isClosed(FORGED);
    }
    await nothingHappened(rows);
  });
});

describe("tricks with timing", () => {
  it("forged updates among other people's edits at the same moment stop only the forger", async () => {
    const vik = await connected(api, boardId, people.viewer);
    await people.setRole(people.commenter, "EDITOR");
    const chitra = await connected(api, boardId, people.commenter);
    const forged = change(mallory, (doc) => objectsIn(doc).get("n")!.delete(mark()));
    for (let i = 0; i < 10; i++) {
      chitra.edit({ [`c${i}`]: note(`c${i}`) });
      mallory.send(forged);
      asha.edit({ [`a${i}`]: note(`a${i}`) });
    }
    await mallory.isClosed(FORGED);
    await Promise.all([chitra.allSaved(), asha.allSaved()]);
    expect([chitra.closedWith, asha.closedWith]).toEqual([undefined, undefined]);
    const stored = await boardInDatabase(api, boardId);
    expect(Object.keys(stored)).toHaveLength(21);
    expect(stored).not.toHaveProperty("n");
    await Promise.all([asha, chitra, vik].map((tab) => tab.shows(stored)));
  });

  it("keeps honest edits that were confirmed before the forged one", async () => {
    mallory.edit({ honest: note("honest") });
    await mallory.allSaved();
    mallory.send(change(mallory, (doc) => objectsIn(doc).get("n")!.delete(mark())));
    await mallory.isClosed(FORGED);
    expect(mallory.saved).toBe(mallory.sent - 1);
    await asha.shows({ m: note("m"), honest: note("honest") });
    expect(await boardInDatabase(api, boardId)).toEqual(asha.objects);
  });

  it("a deletion can't be cancelled before it arrives", async () => {
    // Mallory has somehow seen Asha's deletion while it was still on its way to the server.
    await asha.disconnect();
    asha.edit({ m: null });
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(asha.doc));
    const before = Y.encodeStateVector(doc);
    objectsIn(doc).get("m")!.delete(mark());
    mallory.send(Y.encodeStateAsUpdate(doc, before));
    await mallory.isClosed(CONFLICT);
    await asha.connect(api);
    await asha.allSaved();
    expect(await boardInDatabase(api, boardId)).toEqual({});
  });

  it("nor can someone take Asha's deletion, send it as their own and undo it", async () => {
    await asha.disconnect();
    asha.edit({ m: null });
    mallory.send(Y.encodeStateAsUpdate(asha.doc, Y.encodeStateVector(mallory.doc)));
    await mallory.isClosed(FORGED);
    await asha.connect(api);
    await asha.allSaved();
    expect(await boardInDatabase(api, boardId)).toEqual({});
  });

  it("writing under Asha's session number doesn't block her later work", async () => {
    const fillUp = (doc: Y.Doc) => {
      for (let i = 0; i < 100; i++) objectsIn(doc).get("m")!.set("x", i);
    };
    mallory.send(change(mallory, fillUp, asha.doc.clientID));
    await mallory.isClosed(FORGED);
    // If the server had taken it, it would believe it already has Asha's next edits and drop them.
    asha.edit({ real: note("real") });
    asha.edit({ m: null });
    await asha.allSaved();
    expect(await boardInDatabase(api, boardId)).toEqual({ real: note("real") });
  });
});

describe("after a server restart", () => {
  it("still knows whose deletion it was: Asha can undo it, Mallory can't touch it", async () => {
    const first = await startApi();
    const t = await setupBoard(first);
    const [a, m] = await Promise.all([connected(first, t.boardId, t.editor), connected(first, t.boardId, t.owner)]);
    a.edit({ n: note("n", { text: "plan" }) });
    a.edit({ n: null });
    await a.allSaved();
    await expect.poll(() => Y.encodeStateVector(m.doc)).toEqual(Y.encodeStateVector(a.doc));
    await first.stop();
    await Promise.all([a.isClosed(1012), m.isClosed(1012)]);

    const second = await startApi();
    try {
      const forge = (doc: Y.Doc) => objectsIn(doc).get("n")!.delete(`deletedBy:${a.doc.clientID}`);
      for (const session of [undefined, a.doc.clientID]) {
        await m.connect(second);
        m.send(change(m, forge, session));
        await m.isClosed(FORGED);
      }
      expect(await boardInDatabase(second, t.boardId)).toEqual({});
      await a.connect(second);
      a.history.undo();
      await a.allSaved();
      expect(await boardInDatabase(second, t.boardId)).toEqual({ n: note("n", { text: "plan" }) });
      a.history.redo();
      await a.allSaved();
      expect(await boardInDatabase(second, t.boardId)).toEqual({});
    } finally {
      await second.stop();
    }
  });

  it("refuses to write for a session whose owner isn't on record", async () => {
    await Promise.all([asha.disconnect(), mallory.disconnect()]);
    await api.db.boardSession.deleteMany({ where: { boardId } });
    await mallory.connect(api);
    mallory.send(change(mallory, (doc) => objectsIn(doc).get("n")!.delete(mark()), asha.doc.clientID));
    await mallory.isClosed(FORGED);
    expect(await boardInDatabase(api, boardId)).toEqual({ m: note("m") });
  });
});
