import type { Box, CanvasObject, Handle, Objects, ObjectType, Point, Viewport } from "./types.ts";

// Pure maths for the canvas: no React, no DOM and no state.

export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 4;
export const MIN_SIZE = 40;
/** Anything drawn smaller than this would be hard to see or click. */
export const MIN_DRAWN = 8;

export const DEFAULT_SIZE: Record<ObjectType, { w: number; h: number }> = {
  sticky: { w: 200, h: 200 },
  text: { w: 260, h: 32 },
  rect: { w: 180, h: 120 },
  ellipse: { w: 160, h: 160 },
  connector: { w: 180, h: 0 },
  frame: { w: 480, h: 320 },
};

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export const toWorld = (p: Point, v: Viewport): Point => ({ x: (p.x - v.x) / v.zoom, y: (p.y - v.y) / v.zoom });

export const toScreen = (box: Box, v: Viewport): Box => ({
  x: box.x * v.zoom + v.x,
  y: box.y * v.zoom + v.y,
  w: box.w * v.zoom,
  h: box.h * v.zoom,
});

/** Zooms while keeping the world point under `at` (a screen point) in place. */
export function zoomAt(v: Viewport, at: Point, factor: number): Viewport {
  const zoom = clamp(v.zoom * factor, MIN_ZOOM, MAX_ZOOM);
  const world = toWorld(at, v);
  return { zoom, x: at.x - world.x * zoom, y: at.y - world.y * zoom };
}

export const boxFromPoints = (a: Point, b: Point): Box => ({
  x: Math.min(a.x, b.x),
  y: Math.min(a.y, b.y),
  w: Math.abs(a.x - b.x),
  h: Math.abs(a.y - b.y),
});

/** The box an object covers, with positive width and height even for a connector. */
export const boundsOf = (o: Box): Box => boxFromPoints(o, { x: o.x + o.w, y: o.y + o.h });

export const overlaps = (a: Box, b: Box) =>
  a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h;

/** Whether `inner` lies completely inside `outer`. Touching the edge from the inside counts. */
export const contains = (outer: Box, inner: Box) =>
  inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h;

/** These objects and everything completely inside the frames among them: what moves when they are moved. */
export function withContents(moved: CanvasObject[], objects: Objects): CanvasObject[] {
  const frames = moved.filter((o) => o.type === "frame").map(boundsOf);
  if (frames.length === 0) return moved;
  const ids = new Set(moved.map((o) => o.id));
  const inside = Object.values(objects).filter((o) => !ids.has(o.id) && frames.some((frame) => contains(frame, boundsOf(o))));
  return [...moved, ...inside];
}

/** The smallest box around all objects, or null when there are none. */
export function boundsOfAll(objects: Box[]): Box | null {
  if (objects.length === 0) return null;
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const object of objects) {
    const b = boundsOf(object);
    left = Math.min(left, b.x);
    top = Math.min(top, b.y);
    right = Math.max(right, b.x + b.w);
    bottom = Math.max(bottom, b.y + b.h);
  }
  return { x: left, y: top, w: right - left, h: bottom - top };
}

/** Centres the box on screen, zooming out if needed but never in past 100%. */
export function fitViewport(box: Box | null, screen: { w: number; h: number }): Viewport {
  if (!box) return { x: screen.w / 2, y: screen.h / 2, zoom: 1 };
  const margin = 80;
  const zoom = clamp(
    Math.min((screen.w - margin * 2) / Math.max(box.w, 1), (screen.h - margin * 2) / Math.max(box.h, 1)),
    MIN_ZOOM,
    1,
  );
  return {
    zoom,
    x: screen.w / 2 - (box.x + box.w / 2) * zoom,
    y: screen.h / 2 - (box.y + box.h / 2) * zoom,
  };
}

/** Moves one handle by (dx, dy). The opposite side stays fixed and boxes keep a minimum size. */
export function resize(o: CanvasObject, handle: Handle, dx: number, dy: number): Box {
  const next: Box = { x: o.x, y: o.y, w: o.w, h: o.h };
  if (handle === "start") return { x: o.x + dx, y: o.y + dy, w: o.w - dx, h: o.h - dy };
  if (handle === "end") return { ...next, w: o.w + dx, h: o.h + dy };
  if (handle === "nw" || handle === "sw") {
    next.w = Math.max(MIN_SIZE, o.w - dx);
    next.x = o.x + o.w - next.w;
  } else {
    next.w = Math.max(MIN_SIZE, o.w + dx);
  }
  if (handle === "nw" || handle === "ne") {
    next.h = Math.max(MIN_SIZE, o.h - dy);
    next.y = o.y + o.h - next.h;
  } else if (handle !== "e") {
    next.h = Math.max(MIN_SIZE, o.h + dy);
  }
  return next;
}

/** The size and position of a shape drawn from `a` to `b`. A connector keeps its direction. */
export const drawnBox = (type: ObjectType, a: Point, b: Point): Box =>
  type === "connector" ? { ...a, w: b.x - a.x, h: b.y - a.y } : boxFromPoints(a, b);

/** Makes a drawn box big enough to see. Null if it is so small that it was really a click. */
export function usableBox(type: ObjectType, { x, y, w, h }: Box): Box | null {
  if (type === "connector") return Math.hypot(w, h) < MIN_DRAWN ? null : { x, y, w, h };
  if (w < MIN_DRAWN && h < MIN_DRAWN) return null;
  // A frame needs room for its title.
  const least = type === "frame" ? MIN_SIZE : MIN_DRAWN;
  return { x, y, w: Math.max(w, least), h: Math.max(h, least) };
}

/** Sets the height needed for the text after a resize, keeping the edge opposite the handle in place. */
export const fitResized = (o: Box, handle: Handle, height: number) => ({
  y: handle === "nw" || handle === "ne" ? o.y + o.h - height : o.y,
  h: height,
});

/** The default-size box centred on a click. */
export function defaultBox(type: ObjectType, at: Point): Box {
  const size = DEFAULT_SIZE[type];
  // Text starts where you click; everything else is centred there.
  return type === "text" ? { x: at.x, y: at.y - size.h / 2, ...size } : { x: at.x - size.w / 2, y: at.y - size.h / 2, ...size };
}
