import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { boardKey, drawable, forgetBoard, parseBoard, readBoard, repairBoard } from "../src/canvas/storage.ts";
import { createCanvasStore } from "../src/canvas/store.ts";
import { connectStorage } from "../src/canvas/sync.ts";
import type { CanvasObject } from "../src/canvas/types.ts";

const key = boardKey("user", "board");
const object = (id: string, fields: Partial<CanvasObject> = {}): CanvasObject => ({
  id, type: "sticky", x: 0, y: 0, w: 100, h: 100, z: 1, text: "", color: "yellow", ...fields,
});

/** Behaves like localStorage: values are properties, methods are not listed. */
function fakeStorage() {
  const storage = Object.create({
    getItem: (name: string) => storage[name] ?? null,
    setItem: (name: string, value: string) => void (storage[name] = value),
    removeItem: (name: string) => void delete storage[name],
  });
  return storage;
}
let storage: ReturnType<typeof fakeStorage>;
beforeEach(() => {
  vi.useFakeTimers();
  storage = fakeStorage();
  vi.stubGlobal("localStorage", storage);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Opens the board as a browser tab would. */
function openTab() {
  const events = new EventTarget();
  const page = Object.assign(new EventTarget(), { visibilityState: "visible" });
  vi.stubGlobal("window", events);
  vi.stubGlobal("document", page);
  const store = createCanvasStore(drawable(readBoard(key).entries), false);
  const statuses: string[] = [];
  const connection = connectStorage(store, key, (status) => statuses.push(status));
  return {
    s: () => store.getState(),
    statuses,
    save: connection.save,
    /** The event the browser sends when another tab saves. */
    hear: (newValue: string | null = storage[key] ?? null) =>
      events.dispatchEvent(Object.assign(new Event("storage"), { key, newValue })),
  };
}
const stored = (objects: unknown[]) => JSON.stringify({ rev: "r0", base: null, objects });
const storedIds = () => Object.keys(readBoard(key).entries).sort();

it("keeps objects added in two tabs, even if neither heard from the other", () => {
  const [one, two] = [openTab(), openTab()];
  one.s().edit({ a: object("a") });
  two.s().edit({ b: object("b") });
  one.save();
  two.save();
  expect(storedIds()).toEqual(["a", "b"]);
  one.hear();
  expect(Object.keys(one.s().objects).sort()).toEqual(["a", "b"]);
});

it("merges edits to different fields of one object, and passes on deletes", () => {
  storage[key] = stored([object("a"), object("b")]);
  const [one, two] = [openTab(), openTab()];
  one.s().edit({ a: { x: 50 } });
  two.s().edit({ a: { text: "hello" } });
  one.save();
  two.hear();
  two.save();
  one.hear();
  for (const tab of [one, two]) expect(tab.s().objects.a).toEqual(object("a", { x: 50, text: "hello" }));
  one.s().edit({ b: null });
  one.save();
  two.hear();
  two.s().edit({ a: { y: 9 } });
  two.save();
  expect(storedIds()).toEqual(["a"]);
});

it("recovers when two tabs save at the same moment", () => {
  storage[key] = stored([object("old")]);
  const [one, two] = [openTab(), openTab()];
  one.s().edit({ a: object("a"), old: null });
  two.s().edit({ b: object("b") });
  // Tab two reads the storage before tab one's save is visible, so it replaces that save.
  const before = storage[key];
  one.save();
  const fromOne = storage[key];
  storage[key] = before;
  two.save();
  expect(storedIds()).toEqual(["b", "old"]);
  one.hear();
  two.hear(fromOne);
  vi.advanceTimersByTime(1000);
  expect(storedIds()).toEqual(["a", "b"]);
  one.hear();
  two.hear();
  const settled = storage[key];
  vi.advanceTimersByTime(5000);
  expect(storage[key]).toBe(settled);
  for (const tab of [one, two]) expect(Object.keys(tab.s().objects).sort()).toEqual(["a", "b"]);
});

it("does not bring back its own old value after another tab changed it", () => {
  storage[key] = stored([object("a")]);
  const [one, two] = [openTab(), openTab()];
  one.s().edit({ a: { x: 1 } });
  one.save();
  two.hear();
  two.s().edit({ a: { x: 2 } });
  two.save();
  one.hear();
  vi.advanceTimersByTime(1000);
  expect(readBoard(key).entries.a!.x).toBe(2);
});

it("saves on its own shortly after a change", () => {
  const tab = openTab();
  tab.s().edit({ a: object("a") });
  expect(storedIds()).toEqual([]);
  vi.advanceTimersByTime(300);
  expect(storedIds()).toEqual(["a"]);
  expect(tab.s().unsaved).toEqual({});
});

it("does not save a text element until something is typed", () => {
  const tab = openTab();
  tab.s().begin();
  tab.s().preview({ t: object("t", { type: "text" }) });
  tab.s().startEdit("t");
  tab.save();
  expect(storedIds()).toEqual([]);
  storage[key] = stored([object("other")]);
  tab.hear();
  expect(tab.s().editingId).toBe("t");
  tab.s().preview({ t: { text: "Hi" } });
  tab.save();
  expect(storedIds()).toEqual(["other", "t"]);
});

it("tries again after the storage was full", () => {
  const tab = openTab();
  const setItem = vi.spyOn(Object.getPrototypeOf(storage), "setItem").mockImplementation(() => {
    throw new Error("QuotaExceededError");
  });
  tab.s().edit({ a: object("a") });
  tab.save();
  expect(storedIds()).toEqual([]);
  setItem.mockRestore();
  tab.s().edit({ b: object("b") });
  tab.save();
  expect(storedIds()).toEqual(["a", "b"]);
  expect(tab.statuses).toEqual(["full", "saved"]);
});

it("reports damaged data and leaves it alone", () => {
  const cut = stored([object("a")]).slice(0, -3);
  expect(parseBoard(cut)).toEqual({ status: "damaged", entries: {}, raw: cut });
  expect(parseBoard("{}").status).toBe("damaged");
  const partly = stored([object("a"), { ...object("b"), x: null }]);
  expect(parseBoard(partly)).toEqual({ status: "damaged", entries: { a: object("a") }, raw: partly });

  const tab = openTab();
  storage[key] = cut;
  tab.s().edit({ c: object("c") });
  tab.save();
  expect(storage[key]).toBe(cut);
  expect(tab.statuses).toEqual(["damaged"]);

  expect(repairBoard(key, tab.s().objects)).toBe(true);
  expect(storedIds()).toEqual(["c"]);
  expect(Object.keys(storage).filter((name) => storage[name] === cut)).toHaveLength(1);
});

it("does not replace a damaged board when the backup can't be written", () => {
  storage[key] = "broken";
  vi.spyOn(Object.getPrototypeOf(storage), "setItem").mockImplementation(() => {
    throw new Error("QuotaExceededError");
  });
  expect(repairBoard(key, {})).toBe(false);
  expect(storage[key]).toBe("broken");
});

it("keeps object types and fields it doesn't know", () => {
  const frame = { id: "f", type: "frame", title: "Later" };
  storage[key] = stored([frame, { ...object("a"), locked: true }]);
  const tab = openTab();
  expect(Object.keys(tab.s().objects)).toEqual(["a"]);
  tab.s().edit({ a: { x: 3 } });
  tab.save();
  expect(JSON.parse(storage[key]).objects).toEqual([frame, { ...object("a", { x: 3 }), locked: true }]);
});

it("separates users, and forgets only this user's copy of a deleted board", () => {
  expect(boardKey("user", "board")).not.toBe(boardKey("other", "board"));
  const keep = [boardKey("other", "board"), boardKey("user", "board2"), "mirro.token"];
  for (const name of [key, `${key}.damaged.1`, ...keep]) storage[name] = "[]";
  forgetBoard("user", "board");
  expect(Object.keys(storage).sort()).toEqual(keep.sort());
});
