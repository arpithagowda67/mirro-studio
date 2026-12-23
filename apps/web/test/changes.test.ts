import { expect, it } from "vitest";
import { applyChanges, byStackingOrder, mergeChanges, record, tidyStep } from "../src/canvas/changes.ts";
import type { CanvasObject, Changes, Objects } from "../src/canvas/types.ts";

const object = (id: string, fields: Partial<CanvasObject> = {}): CanvasObject => ({
  id, type: "sticky", x: 0, y: 0, w: 100, h: 100, z: 1, text: "", color: "yellow", ...fields,
});
const start: Objects = { a: object("a"), b: object("b") };

it("combines edits to different fields, and does not revive a deleted object", () => {
  const both = applyChanges(applyChanges(start, { a: { x: 5 } }), { a: { text: "hi" } });
  expect(both.a).toEqual(object("a", { x: 5, text: "hi" }));
  expect(applyChanges({}, { a: { x: 5 } })).toEqual({});
});

const sequences: [string, Changes[]][] = [
  ["edit, edit", [{ a: { x: 1 } }, { a: { x: 2, y: 3 } }]],
  ["edit, delete", [{ a: { x: 1 } }, { a: null }]],
  ["delete, edit", [{ a: null }, { a: { x: 1 } }]],
  ["add, edit", [{ c: object("c") }, { c: { text: "new" } }]],
  ["add, delete", [{ c: object("c") }, { c: null }]],
  ["edit, delete, restore, edit", [{ a: { x: 1 } }, { a: null }, { a: object("a", { x: 9 }) }, { a: { y: 4 } }]],
];
it.each(sequences)("merges and reverses: %s", (_name, list) => {
  let objects = start;
  let step = { undo: {}, redo: {} };
  for (const changes of list) {
    step = record(step, objects, changes);
    objects = applyChanges(objects, changes);
  }
  expect(applyChanges(start, list.reduce(mergeChanges))).toEqual(objects);
  const tidy = tidyStep(step, objects) ?? { undo: {}, redo: {} };
  expect(applyChanges(objects, tidy.undo)).toEqual(start);
  expect(applyChanges(start, tidy.redo)).toEqual(objects);
});

it("drops a step that ended where it began", () => {
  const step = record(record({ undo: {}, redo: {} }, start, { a: { x: 5 } }), applyChanges(start, { a: { x: 5 } }), { a: { x: 0 } });
  expect(tidyStep(step, start)).toBeNull();
});

it("orders equal z values the same way everywhere", () => {
  const list = [object("c"), object("a"), object("b", { z: 0 })];
  expect(list.sort(byStackingOrder).map((o) => o.id)).toEqual(["b", "a", "c"]);
  expect(list.reverse().sort(byStackingOrder).map((o) => o.id)).toEqual(["b", "a", "c"]);
});
