import { expect, it } from "vitest";
import * as g from "../src/canvas/geometry.ts";
import type { CanvasObject } from "../src/canvas/types.ts";

const rect: CanvasObject = { id: "a", type: "rect", x: 100, y: 100, w: 200, h: 100, z: 1, text: "", color: "blue" };

it("keeps the point under the cursor in place while zooming, within the limits", () => {
  const at = { x: 300, y: 200 };
  const start = { x: 50, y: -20, zoom: 1 };
  const next = g.zoomAt(start, at, 1.5);
  expect(next.zoom).toBe(1.5);
  expect(g.toWorld(at, next).x).toBeCloseTo(g.toWorld(at, start).x);
  expect(g.toWorld(at, next).y).toBeCloseTo(g.toWorld(at, start).y);
  expect(g.zoomAt(start, at, 1000).zoom).toBe(g.MAX_ZOOM);
  expect(g.zoomAt(start, at, 0.0001).zoom).toBe(g.MIN_ZOOM);
});

it("resizes from a corner, keeping the opposite corner fixed and a minimum size", () => {
  expect(g.resize(rect, "se", 10, 20)).toMatchObject({ x: 100, y: 100, w: 210, h: 120 });
  expect(g.resize(rect, "nw", 10, 20)).toMatchObject({ x: 110, y: 120, w: 190, h: 80 });
  expect(g.resize(rect, "nw", 999, 999)).toMatchObject({ x: 260, y: 160, w: g.MIN_SIZE, h: g.MIN_SIZE });
  expect(g.resize(rect, "e", 10, 20)).toMatchObject({ w: 210, h: 100 });
});

it("moves either end of a connector on its own", () => {
  const line: CanvasObject = { ...rect, type: "connector", w: -50, h: 30 };
  expect(g.resize(line, "start", 10, 5)).toMatchObject({ x: 110, y: 105, w: -60, h: 25 });
  expect(g.resize(line, "end", 10, 5)).toMatchObject({ x: 100, y: 100, w: -40, h: 35 });
  expect(g.boundsOf(line)).toEqual({ x: 50, y: 100, w: 50, h: 30 });
});

it("draws boxes in any direction, but connectors keep their direction", () => {
  const [a, b] = [{ x: 10, y: 10 }, { x: 0, y: 30 }];
  expect(g.drawnBox("rect", a, b)).toEqual({ x: 0, y: 10, w: 10, h: 20 });
  expect(g.drawnBox("connector", a, b)).toEqual({ x: 10, y: 10, w: -10, h: 20 });
});

it("fits everything on screen", () => {
  const box = g.boundsOfAll([rect, { ...rect, x: 3000 }])!;
  const screen = { w: 1000, h: 600 };
  const shown = g.toScreen(box, g.fitViewport(box, screen));
  expect(g.overlaps(shown, { x: 0, y: 0, ...screen })).toBe(true);
  expect(shown.x).toBeGreaterThanOrEqual(0);
  expect(shown.x + shown.w).toBeLessThanOrEqual(screen.w);
  expect(g.fitViewport(null, screen)).toEqual({ x: 500, y: 300, zoom: 1 });
});

it("never leaves a drawn shape invisible", () => {
  expect(g.usableBox("rect", { x: 0, y: 0, w: 100, h: 0 })).toEqual({ x: 0, y: 0, w: 100, h: g.MIN_DRAWN });
  expect(g.usableBox("ellipse", { x: 0, y: 0, w: 2, h: 3 })).toBeNull();
  expect(g.usableBox("connector", { x: 0, y: 0, w: 1, h: -1 })).toBeNull();
  expect(g.usableBox("connector", { x: 0, y: 0, w: -50, h: 0 })).toEqual({ x: 0, y: 0, w: -50, h: 0 });
});

it("grows a resized note away from the handle", () => {
  expect(g.fitResized({ x: 0, y: 150, w: 200, h: 110 }, "nw", 260)).toEqual({ y: 0, h: 260 });
  expect(g.fitResized({ x: 0, y: 0, w: 200, h: 110 }, "se", 260)).toEqual({ y: 0, h: 260 });
});
