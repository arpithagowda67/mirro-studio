import { boundsOf, contains, overlaps } from "./geometry.ts";
import type { Box, CanvasObject, Changes, Objects, Point } from "./types.ts";

// An arrow whose end touches a shape follows it. Nothing about this is stored: what touches is attached,
// as what lies in a frame is in the frame. So it also works for arrows that the AI or the API has drawn.

/** An end this close to a shape touches it. */
const REACH = 16;

export interface Attached {
  arrow: CanvasObject;
  /** The moving shape at each end, as it was before. */
  start?: CanvasObject;
  end?: CanvasObject;
}

const around = ({ x, y, w, h }: Box): Box => ({ x: x - REACH, y: y - REACH, w: w + REACH * 2, h: h + REACH * 2 });
/** How far a point is outside of a box. */
const distance = ({ x, y }: Point, b: Box) => Math.hypot(Math.max(b.x - x, 0, x - b.x - b.w), Math.max(b.y - y, 0, y - b.y - b.h));

/** The arrows that have to follow when these shapes change place or size. Not those that move anyway. */
export function attachedTo(moving: readonly CanvasObject[], objects: Objects): Attached[] {
  const ids = new Set(moving.map(({ id }) => id));
  const holds = (o: CanvasObject) => o.type !== "connector" && o.type !== "frame";
  const shapes = moving.filter(holds);
  if (shapes.length === 0) return [];
  const all = Object.values(objects);
  return all.flatMap((arrow): Attached[] => {
    if (arrow.type !== "connector" || ids.has(arrow.id)) return [];
    const box = boundsOf(arrow);
    if (!shapes.some((shape) => overlaps(around(boundsOf(shape)), box))) return [];
    /** The nearest shape, if it is one of those that move. Of several it lies on, the one in front. */
    const at = (point: Point) => {
      const near = all.filter((o) => holds(o) && contains(around(boundsOf(o)), { ...point, w: 0, h: 0 }));
      near.sort((a, b) => distance(point, boundsOf(a)) - distance(point, boundsOf(b)) || b.z - a.z);
      return near[0] && ids.has(near[0].id) ? near[0] : undefined;
    };
    const [start, end] = [at(arrow), at({ x: arrow.x + arrow.w, y: arrow.y + arrow.h })];
    return start || end ? [{ arrow, start, end }] : [];
  });
}

/** Where a point goes that belongs to a box, when that box becomes another one. */
function carry(point: Point, from: Box, to: Box): Point {
  const along = (p: number, a: number, size: number, b: number, newSize: number) =>
    newSize === size || size === 0 ? p + b - a : p <= a ? p + b - a : p >= a + size ? p - a - size + b + newSize : b + ((p - a) / size) * newSize;
  return { x: along(point.x, from.x, from.w, to.x, to.w), y: along(point.y, from.y, from.h, to.y, to.h) };
}

/** The changes to the arrows when their shapes are now at `places`. */
export function followShapes(attached: readonly Attached[], places: (id: string) => Box | undefined): Changes {
  const changes: Changes = {};
  for (const { arrow, start, end } of attached) {
    const go = (point: Point, shape: CanvasObject | undefined) => {
      const place = shape && places(shape.id);
      return place ? carry(point, shape, place) : point;
    };
    const a = go(arrow, start);
    const b = go({ x: arrow.x + arrow.w, y: arrow.y + arrow.h }, end);
    // Without a length nobody could see or select it.
    if (Math.hypot(b.x - a.x, b.y - a.y) < 1) continue;
    changes[arrow.id] = { x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y };
  }
  return changes;
}
