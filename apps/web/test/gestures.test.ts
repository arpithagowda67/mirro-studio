import { expect, it } from "vitest";
import { createGestures } from "../src/canvas/gestures.ts";
import { createCanvasStore } from "../src/canvas/store.ts";
import type { CanvasObject, Point, Tool } from "../src/canvas/types.ts";

const note: CanvasObject = { id: "a", type: "sticky", x: 0, y: 0, w: 100, h: 100, z: 1, text: "", color: "yellow" };

function setup(tool: Tool = "select", readOnly = false) {
  const store = createCanvasStore({ a: note }, readOnly);
  const s = () => store.getState();
  s().setTool(tool);
  const gestures = createGestures(store, () => undefined);
  const press = (point: Point, objectId?: string) => gestures.press({ pointerId: 1, point, objectId });
  const move = (x: number, y: number) => gestures.move(1, { x, y });
  const release = (x: number, y: number) => gestures.release(1, { x, y }, 0);
  const scroll = (dy: number) => gestures.changeView((state) => state.pan(0, -dy));
  const others = () => Object.values(s().objects).filter((o) => o.id !== "a");
  return { s, gestures, press, move, release, scroll, others };
}

it("keeps a dragged note under the pointer while the view scrolls or zooms", () => {
  const t = setup();
  t.press({ x: 50, y: 50 }, "a");
  t.move(80, 50);
  t.scroll(120);
  expect(t.s().objects.a).toMatchObject({ x: 30, y: 120 });
  t.move(90, 50);
  t.release(90, 50);
  expect(t.s().objects.a).toMatchObject({ x: 40, y: 120 });
  t.s().undo();
  expect(t.s().objects.a).toMatchObject({ x: 0, y: 0 });
});

it("anchors drawing and box selection to the board while it scrolls", () => {
  const draw = setup("rect");
  draw.press({ x: 200, y: 200 });
  draw.move(300, 250);
  draw.scroll(100);
  draw.release(300, 250);
  expect(draw.others()[0]).toMatchObject({ x: 200, y: 200, w: 100, h: 150 });

  const box = setup();
  box.press({ x: 200, y: 300 });
  box.move(210, 310);
  box.scroll(-250);
  expect(box.s().marquee).toEqual({ x: 200, y: 60, w: 10, h: 240 });
});

it.each<Tool>(["rect", "ellipse", "connector"])("never creates an invisible %s", (tool) => {
  const back = setup(tool);
  back.press({ x: 200, y: 200 });
  back.move(260, 200);
  back.move(200, 200);
  back.release(200, 200);
  const [shape] = back.others();
  expect(Math.hypot(shape!.w, shape!.h)).toBeGreaterThan(100);
  expect(back.s().past).toHaveLength(1);
});

it("gives a flat rectangle some height", () => {
  const t = setup("rect");
  t.press({ x: 200, y: 200 });
  t.move(300, 200);
  t.release(300, 200);
  expect(t.others()[0]).toMatchObject({ w: 100, h: 8 });
});

it("Escape cancels a move, a drawing and a box selection", () => {
  const moving = setup();
  moving.press({ x: 50, y: 50 }, "a");
  moving.move(90, 50);
  expect(moving.gestures.escape()).toBe(true);
  moving.move(150, 50);
  moving.release(150, 50);
  expect(moving.s()).toMatchObject({ objects: { a: note }, past: [], pending: null });

  const drawing = setup("ellipse");
  drawing.press({ x: 200, y: 200 });
  drawing.move(300, 300);
  drawing.gestures.escape();
  drawing.release(300, 300);
  expect(drawing.others()).toEqual([]);
  expect(drawing.s().past).toEqual([]);

  const box = setup();
  box.press({ x: 200, y: 200 });
  box.move(10, 10);
  expect(box.s().selected).toEqual(["a"]);
  box.gestures.escape();
  expect(box.s()).toMatchObject({ selected: [], marquee: null });
  box.release(10, 10);
  expect(box.gestures.escape()).toBe(false);
});

it("keeps someone else's text while dragging, and drops the drag if they delete the note", () => {
  const t = setup();
  t.press({ x: 50, y: 50 }, "a");
  t.move(90, 50);
  t.s().setUnsaved({});
  t.s().receive({ a: { ...note, text: "remote" } });
  t.move(100, 50);
  expect(t.s().objects.a).toMatchObject({ x: 50, text: "remote" });
  t.s().setUnsaved({});
  t.s().receive({});
  t.move(120, 50);
  t.release(120, 50);
  expect(t.s()).toMatchObject({ objects: {}, past: [], pending: null });
});

it("only pans for read-only users", () => {
  const t = setup("select", true);
  t.press({ x: 50, y: 50 }, "a");
  t.move(90, 70);
  t.release(90, 70);
  expect(t.s().objects.a).toBe(note);
  expect(t.s().viewport).toEqual({ x: 40, y: 20, zoom: 1 });
});

it("turns a drag into a pinch when a second finger lands, putting the note back", () => {
  const t = setup();
  t.press({ x: 50, y: 50 }, "a");
  t.move(90, 50);
  t.gestures.press({ pointerId: 2, point: { x: 190, y: 50 } });
  expect(t.s().objects.a!.x).toBe(0);
  t.gestures.move(2, { x: 290, y: 50 });
  expect(t.s().viewport.zoom).toBe(2);
});
