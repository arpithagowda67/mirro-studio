import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { startApi, type TestApi } from "../../server/test/helpers.ts";
import { boardInDatabase, note, savedRows, setupBoard } from "../../server/test/live-helpers.ts";
import { boardKey } from "../src/canvas/storage.ts";
import { closeEveryone, openCanvas, type Person } from "./live-helpers.ts";

// Importing a copy from before boards were shared: from the browser's storage, through the real
// server, onto the canvases of everyone who has the board open.

const stored = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (key: string) => stored.get(key) ?? null,
  setItem: (key: string, value: string) => void stored.set(key, value),
  removeItem: (key: string) => void stored.delete(key),
});

let api: TestApi;
let old: typeof import("../src/canvas/oldCopy.ts");
let signIn: (token: string) => void;
beforeAll(async () => {
  api = await startApi();
  vi.stubEnv("VITE_API_URL", api.url);
  old = await import("../src/canvas/oldCopy.ts");
  const { setTokenSource } = await import("../src/lib/api.ts");
  signIn = (token) => setTokenSource({ get: () => token, onRejected: () => {} });
});
afterAll(() => api.stop());

let people: Awaited<ReturnType<typeof setupBoard>>;
let boardId: string;
let key: string;
let raw: string;
let asha: Person;
let olga: Person;
const objects = () => [note(randomUUID(), { text: "old plan" }), note(randomUUID(), { type: "connector", x: 300, h: 0 })];
beforeEach(async () => {
  stored.clear();
  people = await setupBoard(api);
  boardId = people.boardId;
  key = boardKey(people.editor.id, boardId);
  raw = JSON.stringify({ rev: "r1", base: null, objects: objects() });
  stored.set(key, raw);
  signIn(people.editor.token);
  [asha, olga] = await Promise.all([openCanvas(api, boardId, people.editor), openCanvas(api, boardId, people.owner)]);
});
afterEach(closeEveryone);

const copy = () => old.readOldCopy(key)!;

it("does nothing by itself, however long the board is open", async () => {
  olga.add();
  await olga.allSaved();
  await new Promise((done) => setTimeout(done, 300));
  expect(old.isImported(copy(), asha.live)).toBe(false);
  expect(await savedRows(api, boardId)).toBe(1);
  expect(stored.get(key)).toBe(raw);
});

it("imports when asked, shows it to everyone, and leaves the copy until the user deletes it", async () => {
  const mine = copy();
  expect(old.describeCopy(mine)).toBe("1 sticky note, 1 arrow");
  expect(await old.importOldCopy(boardId, mine)).toEqual({ added: 2, known: 0 });
  await Promise.all([asha.shows(await boardInDatabase(api, boardId)), olga.shows(await boardInDatabase(api, boardId))]);
  expect(Object.keys(olga.s().objects)).toHaveLength(2);
  expect(old.isImported(mine, asha.live)).toBe(true);
  expect(stored.get(key)).toBe(raw);
  old.deleteOldCopy(key, mine);
  expect(stored.has(key)).toBe(false);
});

it("doesn't delete a copy that is no longer the one the user was shown", () => {
  const mine = copy();
  stored.set(key, raw.replace("old plan", "newer plan"));
  old.deleteOldCopy(key, mine);
  expect(stored.get(key)).toContain("newer plan");
});

it("imported objects work with selection, drags, deletion and undo", async () => {
  const id = copy().objects[0]!.id;
  await old.importOldCopy(boardId, copy());
  await expect.poll(() => [asha.text(id), olga.text(id)]).toEqual(["old plan", "old plan"]);
  expect(asha.s().canUndo).toBe(false);
  asha.s().select([id]);
  asha.s().begin();
  asha.s().preview({ [id]: { x: 70, y: 0 } });
  await expect.poll(() => olga.s().previews.get(id)?.x).toBe(70);
  await expect.poll(() => olga.s().people[0]?.selected).toEqual([id]);
  asha.s().commit();
  await expect.poll(() => olga.s().objects[id]!.x).toBe(70);
  olga.remove(id);
  await expect.poll(() => asha.s().objects[id]).toBeUndefined();
  // Importing again must not bring it back, and it still counts as imported.
  expect(await old.importOldCopy(boardId, copy())).toEqual({ added: 0, known: 2 });
  expect(old.isImported(copy(), asha.live)).toBe(true);
  expect(asha.s().objects[id]).toBeUndefined();
  olga.s().undo();
  await expect.poll(() => asha.text(id)).toBe("old plan");
});

it("reaches people who were offline, together with their own work", async () => {
  await asha.goOffline();
  const own = asha.add();
  signIn(people.owner.token);
  await old.importOldCopy(boardId, copy());
  await asha.goOnline();
  await asha.allSaved();
  expect(Object.keys(asha.s().objects).sort()).toEqual([own, ...copy().objects.map(({ id }) => id)].sort());
});

describe("when it fails", () => {
  const unchanged = async () => {
    expect(stored.get(key)).toBe(raw);
    expect(old.isImported(copy(), asha.live)).toBe(false);
    expect(await savedRows(api, boardId)).toBe(0);
  };

  it("without permission", async () => {
    signIn(people.viewer.token);
    await expect(old.importOldCopy(boardId, copy())).rejects.toThrow("You don't have permission to do this");
    await unchanged();
  });

  it("without a connection, and succeeds later", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await expect(old.importOldCopy(boardId, copy())).rejects.toThrow("The server can't be reached");
    await unchanged();
    expect(await old.importOldCopy(boardId, copy())).toEqual({ added: 2, known: 0 });
  });

  it("when only the answer gets lost, a second try finds everything there", async () => {
    const real = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementationOnce(async (...args) => {
      await real(...args);
      throw new TypeError("Failed to fetch");
    });
    await expect(old.importOldCopy(boardId, copy())).rejects.toThrow("The server can't be reached");
    expect(stored.get(key)).toBe(raw);
    expect(await old.importOldCopy(boardId, copy())).toEqual({ added: 0, known: 2 });
    expect(await savedRows(api, boardId)).toBe(1);
  });

  it("because something in the copy makes no sense to the server", async () => {
    raw = JSON.stringify({ rev: "r1", base: null, objects: [...objects(), { id: "f", type: "frame" }] });
    stored.set(key, raw);
    await expect(old.importOldCopy(boardId, copy())).rejects.toThrow("1 of the 3 objects in this copy can't be read. Nothing was imported.");
    await unchanged();
  });
});

describe("reading the copy", () => {
  it("finds none, or an empty one", () => {
    expect(old.readOldCopy("other")).toBeNull();
    stored.set(key, JSON.stringify({ rev: "r1", base: null, objects: [note("t", { type: "text", text: " " })] }));
    expect(old.readOldCopy(key)).toBeNull();
  });

  it.each(['{"objects":[{"id"', JSON.stringify({ objects: [note("a"), { id: "b", type: "sticky" }] })])(
    "a damaged one can only be downloaded, exactly as it is",
    (damaged) => {
      stored.set(key, damaged);
      expect(old.readOldCopy(key)).toEqual({ raw: damaged, damaged: true, objects: [] });
      expect(old.isImported(old.readOldCopy(key)!, asha.live)).toBe(false);
    },
  );
});
