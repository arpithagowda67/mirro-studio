import { beforeEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createHistory, onObjectsChanged, readObjects, writeChanges } from "@mirro/board";
import { createCanvasStore } from "../src/canvas/store.ts";
import type { Changes, ObjectType } from "../src/canvas/types.ts";

// The store on a shared document, without a server.

let doc: Y.Doc;
let updates: number;
let store: ReturnType<typeof createCanvasStore>;
const s = () => store.getState();
beforeEach(() => {
  doc = new Y.Doc();
  const history = createHistory(doc);
  store = createCanvasStore({}, false, { ...history, objects: () => readObjects(doc) });
  onObjectsChanged(doc, () => s().receive(readObjects(doc)));
  updates = 0;
  doc.on("update", () => updates++);
});
function add(type: ObjectType = "sticky") {
  const o = s().build(type, { x: 0, y: 0, w: 100, h: 100 });
  s().edit({ [o.id]: o });
  return o.id;
}
/** Draws an object and starts typing in it, as the tools do. */
function draw(type: ObjectType) {
  s().begin();
  const o = s().build(type, { x: 0, y: 0, w: 100, h: 100 });
  s().preview({ [o.id]: o });
  s().select([o.id]);
  s().startEdit(o.id);
  return o.id;
}
const type = (id: string, text: string) => s().preview({ [id]: { text, h: 100 + text.length } });
const shared = (id: string) => readObjects(doc)[id];

it("keeps a drag to itself until it ends, then shares it as one step", () => {
  const id = add();
  updates = 0;
  s().begin();
  for (const x of [5, 10, 40]) s().preview({ [id]: { x, y: 0 } });
  expect([s().objects[id]!.x, shared(id)!.x, updates]).toEqual([40, 0, 0]);
  s().commit();
  expect([s().objects[id]!.x, shared(id)!.x, updates]).toEqual([40, 40, 1]);
  s().undo();
  expect(shared(id)!.x).toBe(0);
  s().undo();
  expect([s().objects, s().canUndo, s().canRedo]).toEqual([{}, false, true]);
  s().redo();
  s().redo();
  expect(shared(id)!.x).toBe(40);
});

it("shares nothing for a drag that was cancelled or ended where it began", () => {
  const id = add();
  updates = 0;
  s().begin();
  s().preview({ [id]: { x: 5 } });
  s().cancel();
  s().begin();
  s().preview({ [id]: { x: 5 } });
  s().preview({ [id]: { x: 0 } });
  s().commit();
  expect([s().objects[id]!.x, updates]).toEqual([0, 0]);
});

it("shares typing letter by letter, but creating and typing is one undo step", () => {
  const id = draw("sticky");
  expect(shared(id)).toBeDefined();
  type(id, "H");
  expect(shared(id)!.text).toBe("H");
  type(id, "Hi");
  s().finishEdit();
  expect(shared(id)).toMatchObject({ text: "Hi", h: 102 });
  expect(s().selected).toEqual([id]);
  s().undo();
  expect([s().objects, s().canUndo]).toEqual([{}, false]);
  s().redo();
  expect(s().objects[id]!.text).toBe("Hi");
});

it("keeps an empty text element away from others, and leaves no undo step behind", () => {
  add();
  const id = draw("text");
  expect([shared(id), s().objects[id] !== undefined]).toEqual([undefined, true]);
  s().finishEdit();
  expect(s().objects[id]).toBeUndefined();
  // Typed something and removed it again.
  const other = draw("text");
  type(other, "x");
  expect(shared(other)!.text).toBe("x");
  type(other, "");
  s().finishEdit();
  expect([shared(other), s().canRedo]).toEqual([undefined, false]);
  // The next undo is about the note.
  s().undo();
  expect(s().objects).toEqual({});
});

it("deletes existing text that was emptied, and undo brings it back", () => {
  const id = draw("text");
  type(id, "Hi");
  s().finishEdit();
  s().startEdit(id);
  type(id, " ");
  s().finishEdit();
  expect(shared(id)).toBeUndefined();
  s().undo();
  expect(s().objects[id]!.text).toBe("Hi");
});

it("makes one step of a held arrow key, and a new one after anything else", () => {
  const id = add();
  s().select([id]);
  s().moveSelected(1, 0, false);
  s().moveSelected(1, 0, true);
  s().moveSelected(1, 0, true);
  s().setColor("pink");
  s().moveSelected(1, 0, true);
  expect(shared(id)).toMatchObject({ x: 4, color: "pink" });
  s().undo();
  expect(shared(id)).toMatchObject({ x: 3, color: "pink" });
  s().undo();
  s().undo();
  expect(shared(id)).toMatchObject({ x: 0, color: "yellow" });
});

describe("while someone else is working", () => {
  /** Someone else's edit, made in their own copy of the board. */
  function theirs(changes: Changes) {
    const other = new Y.Doc();
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
    writeChanges(other, changes);
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(other), "server");
  }

  it("shows their changes during a drag, and writes only what was dragged", () => {
    const id = add();
    s().begin();
    s().preview({ [id]: { x: 50, y: 0 } });
    theirs({ [id]: { color: "green", x: 7, y: 7 } });
    expect(s().objects[id]).toMatchObject({ x: 50, color: "green" });
    s().commit();
    expect(shared(id)).toMatchObject({ x: 50, y: 0, color: "green" });
  });

  it("merges their typing into the note being edited", () => {
    const id = draw("sticky");
    type(id, "plan");
    theirs({ [id]: { text: "plan B" } });
    expect(s().objects[id]!.text).toBe("plan B");
    type(id, "my plan B");
    s().finishEdit();
    expect(shared(id)!.text).toBe("my plan B");
    s().undo();
    expect(shared(id)!.text).toBe(" B");
  });

  it("ends the edit or drag of an object they delete", () => {
    const [a, b] = [add(), add()];
    s().select([a, b]);
    s().startEdit(a);
    theirs({ [a]: null });
    expect(s()).toMatchObject({ editingId: null, pending: null });
    s().begin();
    s().preview({ [b]: { x: 9 } });
    theirs({ [b]: null });
    s().commit();
    expect([s().objects, s().selected]).toEqual([{}, []]);
  });

  it("explains when undo kept or skipped something because of them", () => {
    const id = add();
    s().select([id]);
    s().setColor("pink");
    theirs({ [id]: { color: "green" } });
    s().undo();
    expect(s().hint).toMatch(/someone else has changed it/);
    s().undo();
    expect(s().hint).toMatch(/Kept/);
    expect(s().objects[id]!.color).toBe("green");
    s().select([id]);
    s().moveSelected(1, 0, false);
    expect(s().hint).toBeNull();
  });
});

it("stops an edit in progress when it becomes read-only, and then refuses everything", () => {
  const id = add();
  s().begin();
  s().preview({ [id]: { x: 50 } });
  s().setReadOnly(true);
  expect(s()).toMatchObject({ pending: null, tool: "hand" });
  expect(s().objects[id]!.x).toBe(0);
  updates = 0;
  s().select([id]);
  s().undo();
  s().deleteSelected();
  s().setColor("pink");
  s().startEdit(id);
  s().commit();
  expect(updates).toBe(0);
  s().setReadOnly(false);
  s().undo();
  expect(s().objects).toEqual({});
});
