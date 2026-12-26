import { describe, expect, it } from "vitest";
import { attachedTo } from "../src/canvas/arrows.ts";
import { createGestures } from "../src/canvas/gestures.ts";
import { createCanvasStore } from "../src/canvas/store.ts";
import type { CanvasObject } from "../src/canvas/types.ts";

const box = (id: string, x: number, y = 0, more: Partial<CanvasObject> = {}): CanvasObject => ({ id, type: "rect", x, y, w: 100, h: 100, z: 1, text: "", color: "blue", ...more });
/** From the right side of `a` to the left side of `b`, each with a small gap, as the AI draws them. */
const arrow = box("arrow", 104, 50, { type: "connector", w: 192, h: 0 });

function setup(...objects: CanvasObject[]) {
  const store = createCanvasStore(Object.fromEntries(objects.map((o) => [o.id, o])), false);
  const s = () => store.getState();
  const gestures = createGestures(store, () => undefined);
  const drag = (objectId: string, from: [number, number], to: [number, number], handle?: "se") => {
    const [a, b] = [from, to].map(([x, y]) => ({ x, y })) as [{ x: number; y: number }, { x: number; y: number }];
    gestures.press({ pointerId: 1, point: a, objectId, handle });
    gestures.move(1, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
    gestures.move(1, b);
    gestures.release(1, b, 0);
  };
  const place = () => (({ x, y, w, h }) => ({ x, y, w, h }))(s().objects.arrow!);
  return { store, s, drag, place };
}

describe("arrows follow the shapes they touch", () => {
  it("one end when one shape is dragged, in one undo step", () => {
    const { s, drag, place } = setup(box("a", 0), box("b", 300), arrow);
    drag("b", [350, 50], [400, 150]);
    expect(place()).toEqual({ x: 104, y: 50, w: 242, h: 100 });
    drag("a", [50, 50], [50, 20]);
    expect(place()).toEqual({ x: 104, y: 20, w: 242, h: 130 });
    s().undo();
    s().undo();
    expect(s().objects).toEqual({ a: box("a", 0), b: box("b", 300), arrow });
  });

  it("both ends when both shapes move, once if the arrow is selected too, and with the arrow keys", () => {
    const { s, place } = setup(box("a", 0), box("b", 300), arrow);
    s().select(["a", "b"]);
    s().moveSelected(10, 5, false);
    s().moveSelected(10, 5, true);
    expect(place()).toEqual({ x: 124, y: 60, w: 192, h: 0 });
    s().select(["a", "b", "arrow"]);
    s().moveSelected(-20, -10, false);
    expect(place()).toEqual({ x: 104, y: 50, w: 192, h: 0 });
  });

  it("when a shape is resized", () => {
    const { s, drag, place } = setup(box("a", 0), box("b", 300), arrow);
    s().select(["a"]);
    drag("a", [100, 100], [160, 100], "se");
    expect(place()).toEqual({ x: 164, y: 50, w: 132, h: 0 });
  });

  it("but not to a shape that is only near, to a frame, or to one behind the shape it points at", () => {
    const all = [box("near", 0, 70), box("behind", 220, 0, { w: 100 }), box("b", 290, 0, { z: 5 }), box("frame", 0, -200, { type: "frame", w: 900, h: 500 }), arrow];
    const objects = Object.fromEntries(all.map((o) => [o.id, o]));
    const ends = (id: string) => attachedTo([objects[id]!], objects).map(({ start, end }) => [start?.id, end?.id]);
    expect(ends("near")).toEqual([]);
    expect(ends("behind")).toEqual([]);
    expect(ends("b")).toEqual([[undefined, "b"]]);
    expect(ends("frame")).toEqual([]);
  });

  it("and a cancelled drag puts the arrow back", () => {
    const { store, s } = setup(box("a", 0), box("b", 300), arrow);
    const gestures = createGestures(store, () => undefined);
    gestures.press({ pointerId: 1, point: { x: 350, y: 50 }, objectId: "b" });
    gestures.move(1, { x: 450, y: 50 });
    expect(s().objects.arrow!.w).toBe(292);
    gestures.escape();
    expect(s().objects.arrow).toEqual(arrow);
  });
});
