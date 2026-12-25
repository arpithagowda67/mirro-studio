import { expect, it } from "vitest";
import * as Y from "yjs";
import { applyPlan, createHistory, isPlanApplied, readObjects, revertPlan, type BoardPlan, type CanvasObject } from "../src/index.ts";

const JOB = "0b0e6c1e-7f0a-4a53-9d53-0c8d3b1f2a11";
const note = (id: string, fields: Partial<CanvasObject> = {}): CanvasObject => ({ id, type: "sticky", x: 0, y: 0, w: 100, h: 100, z: 5, text: id, color: "yellow", ...fields });
const plan: BoardPlan = {
  add: [{ type: "frame", x: 500, y: 0, w: 300, h: 300, text: "Theme", color: "slate" }, { type: "rect", x: 520, y: 200, w: 50, h: 50, text: "", color: "blue" }],
  move: [{ id: "a", from: { x: 0, y: 0 }, to: { x: 520, y: 60 } }],
};
function setup() {
  const doc = new Y.Doc();
  const history = createHistory(doc);
  history.edit({ a: note("a"), b: note("b", { x: 200 }) });
  return { history, objects: () => readObjects(doc), before: readObjects(doc) };
}

it("applies as one undo step, which can be redone or applied again", () => {
  const { history, objects, before } = setup();
  history.edit(applyPlan(JOB, plan, objects(), "r1"));
  expect(objects().a).toMatchObject({ x: 520, y: 60 });
  expect(Object.keys(objects())).toHaveLength(4);
  expect(isPlanApplied(JOB, objects())).toBe(true);
  history.undo();
  expect(objects()).toEqual(before);
  expect(isPlanApplied(JOB, objects())).toBe(false);
  history.redo();
  expect(isPlanApplied(JOB, objects())).toBe(true);
  history.undo();
  history.edit(applyPlan(JOB, plan, objects(), "r2"));
  expect(Object.keys(objects())).toHaveLength(4);
});

it("can be taken back by anyone, except for what was edited since", () => {
  const { history, objects, before } = setup();
  history.edit(applyPlan(JOB, plan, objects(), "r1"));
  expect(revertPlan("11111111-7f0a-4a53-9d53-0c8d3b1f2a11", plan, objects())).toEqual({});
  const rect = Object.values(objects()).find((o) => o.type === "rect")!;
  history.edit({ [rect.id]: { text: "Mine" }, a: { x: 521 } });
  history.edit(revertPlan(JOB, plan, objects()));
  expect(Object.keys(objects()).sort()).toEqual(["a", "b", rect.id].sort());
  expect(objects().a!.x).toBe(521);
  history.undo();
  history.undo();
  history.edit(revertPlan(JOB, plan, objects()));
  expect(objects()).toEqual(before);
});

it("moves aside for what was put there meanwhile, and can still be taken back", () => {
  const { history, objects } = setup();
  history.edit({ c: note("c", { x: 550 }) });
  const before = objects();
  history.edit(applyPlan(JOB, plan, objects(), "r1"));
  const frame = Object.values(objects()).find((o) => o.type === "frame")!;
  expect(frame.x).toBeGreaterThan(650);
  expect(objects().a!.x - frame.x).toBe(20);
  history.edit(revertPlan(JOB, plan, objects()));
  expect(objects()).toEqual(before);
});

it("leaves out deleted notes, and does nothing if all are gone", () => {
  const { history, objects } = setup();
  history.edit({ a: null });
  expect(applyPlan(JOB, plan, objects(), "r1")).toEqual({});
});
