import { expect, it } from "vitest";
import { createCanvasStore } from "../src/canvas/store.ts";
import type { ObjectType } from "../src/canvas/types.ts";

function setup() {
  const store = createCanvasStore({}, false);
  const s = () => store.getState();
  const add = (type: ObjectType = "sticky") => {
    const o = s().build(type, { x: 0, y: 0, w: 100, h: 100 });
    s().edit({ [o.id]: o });
    return o.id;
  };
  return { s, add };
}

it("treats a whole drag as one undo step", () => {
  const { s, add } = setup();
  const id = add();
  const original = s().objects[id]!;
  s().begin();
  for (const x of [5, 10, 40]) s().preview({ [id]: { ...original, x } });
  s().commit();
  expect(s().objects[id]!.x).toBe(40);
  s().undo();
  expect(s().objects[id]!.x).toBe(0);
  s().undo();
  expect(s().objects).toEqual({});
  s().redo();
  s().redo();
  expect(s().objects[id]!.x).toBe(40);
});

it("drops the redo steps after a new edit, and ignores a drag that changed nothing", () => {
  const { s, add } = setup();
  add();
  s().undo();
  add();
  expect(s().future).toEqual([]);
  s().begin();
  s().commit();
  expect(s().past).toHaveLength(1);
});

it("cancels an unfinished change", () => {
  const { s, add } = setup();
  const id = add();
  s().begin();
  s().preview({ [id]: null });
  s().cancel();
  expect(s().objects[id]).toBeDefined();
  expect(s().past).toHaveLength(1);
});

it("creates and types text as one step, and leaves nothing behind when it is empty", () => {
  const { s } = setup();
  const create = () => {
    s().begin();
    const o = s().build("text", { x: 0, y: 0, w: 100, h: 30 });
    s().preview({ [o.id]: o });
    s().startEdit(o.id);
    return o;
  };
  create();
  s().finishEdit();
  expect([s().objects, s().past, s().selected]).toEqual([{}, [], []]);
  const o = create();
  s().preview({ [o.id]: { ...o, text: "Hi" } });
  s().finishEdit();
  expect(s().objects[o.id]!.text).toBe("Hi");
  expect(s().past).toHaveLength(1);
  // Clearing existing text deletes it, and that can be undone.
  s().startEdit(o.id);
  s().preview({ [o.id]: { ...o, text: " " } });
  s().finishEdit();
  expect(s().objects).toEqual({});
  s().undo();
  expect(s().objects[o.id]!.text).toBe("Hi");
});

it("moves, colours, duplicates and deletes a multiple selection", () => {
  const { s, add } = setup();
  const [a, b, c] = [add(), add("rect"), add()];
  s().select([a, b]);
  s().moveSelected(10, 0, false);
  s().moveSelected(10, 0, true);
  expect([a, b, c].map((id) => s().objects[id]!.x)).toEqual([20, 20, 0]);
  s().undo();
  expect(s().objects[a]!.x).toBe(0);
  s().setColor("pink");
  expect([a, b, c].map((id) => s().objects[id]!.color)).toEqual(["pink", "pink", "yellow"]);
  expect(s().build("sticky", { x: 0, y: 0, w: 1, h: 1 }).color).toBe("pink");
  s().duplicateSelected();
  expect(Object.keys(s().objects)).toHaveLength(5);
  expect(s().selected).not.toContain(a);
  s().deleteSelected();
  expect(Object.keys(s().objects).sort()).toEqual([a, b, c].sort());
  expect(s().selected).toEqual([]);
});

it("refuses every edit when read-only", () => {
  const object = createCanvasStore({}, false).getState().build("sticky", { x: 0, y: 0, w: 1, h: 1 });
  const initial = { [object.id]: object };
  const store = createCanvasStore(initial, true);
  const s = store.getState();
  s.select([object.id]);
  s.setTool("sticky");
  s.edit({ [object.id]: null });
  s.setColor("pink");
  s.moveSelected(5, 5, false);
  s.duplicateSelected();
  s.deleteSelected();
  s.startEdit(object.id);
  s.begin();
  s.preview({ [object.id]: null });
  s.commit();
  s.undo();
  expect(store.getState().objects).toBe(initial);
  expect(store.getState()).toMatchObject({ tool: "hand", editingId: null, past: [] });
});

it("starts a new undo step for each arrow-key press, and never extends an older one", () => {
  const { s, add } = setup();
  const [a, b] = [add(), add()];
  const x = (id: string) => s().objects[id]!.x;
  s().select([a]);
  s().setColor("pink");
  s().moveSelected(1, 0, false);
  s().undo();
  // The key is still held after undoing: this must not join the colour change.
  s().moveSelected(1, 0, true);
  s().moveSelected(1, 0, true);
  s().undo();
  expect(s().objects[a]).toMatchObject({ x: 0, color: "pink" });
  s().moveSelected(1, 0, false);
  s().select([b]);
  s().moveSelected(1, 0, true);
  s().undo();
  expect([x(a), x(b)]).toEqual([1, 0]);
});

it("stores only changed fields in each undo step", () => {
  const { s, add } = setup();
  const id = add();
  s().select([id]);
  s().moveSelected(5, 0, false);
  expect(s().past.at(-1)).toEqual({ undo: { [id]: { x: 0 } }, redo: { [id]: { x: 5 } } });
});

it("keeps another person's changes when undoing, redoing or cancelling", () => {
  const { s, add } = setup();
  const [mine, theirs] = [add(), add()];
  s().setUnsaved({});
  s().begin();
  s().preview({ [mine]: { x: 50 } });
  const o = s().objects;
  s().receive({ [mine]: { ...o[mine]!, x: 0, text: "remote" }, [theirs]: { ...o[theirs]!, color: "green" } });
  expect(s().objects[mine]).toMatchObject({ x: 50, text: "remote" });
  s().commit();
  s().undo();
  expect(s().objects[mine]).toMatchObject({ x: 0, text: "remote" });
  s().redo();
  s().begin();
  s().preview({ [mine]: { x: 99 } });
  s().cancel();
  expect(s().objects[mine]).toMatchObject({ x: 50, text: "remote" });
  expect(s().objects[theirs]!.color).toBe("green");
});

it("survives a remote delete of the object being edited", () => {
  const { s, add } = setup();
  const [a, b] = [add(), add()];
  s().setUnsaved({});
  s().startEdit(a);
  s().preview({ [a]: { text: "typing" } });
  s().receive({ [b]: s().objects[b]! });
  expect(s()).toMatchObject({ editingId: null, pending: null, selected: [] });
  s().preview({ [a]: { text: "late" } });
  expect(Object.keys(s().objects)).toEqual([b]);
  s().undo();
  expect(s().objects).toEqual({});
});

it("does not re-create unchanged objects when receiving", () => {
  const { s, add } = setup();
  const [a, b] = [add(), add()];
  s().setUnsaved({});
  const before = s().objects;
  s().receive(structuredClone(before));
  expect(s().objects).toBe(before);
  s().receive({ ...structuredClone(before), [a]: { ...before[a]!, x: 7 } });
  expect(s().objects[b]).toBe(before[b]);
});
