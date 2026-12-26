import { attachedTo, followShapes, type Attached } from "./arrows.ts";
import { boxFromPoints, boundsOf, defaultBox, drawnBox, fitResized, contains, overlaps, resize, toWorld, usableBox, withContents } from "./geometry.ts";
import type { CanvasStore } from "./store.ts";
import type { CanvasObject, Handle, ObjectType, Point } from "./types.ts";

const DRAG_THRESHOLD = 4;
const DOUBLE_TAP_MS = 400;

/**
 * What the pointer is doing between press and release.
 * `from` is in world coordinates, so it stays on the same spot of the board if the view scrolls.
 */
type Gesture =
  /** `tap` is where it started on screen, for people who may only look, until they really move the board. */
  | { kind: "pan"; tap?: Point; objectId?: string }
  | { kind: "pinch" }
  | { kind: "marquee"; from: Point; base: string[]; dragged: boolean }
  | { kind: "move"; from: Point; tapped: string; originals: CanvasObject[]; arrows: Attached[]; dragged: boolean }
  | { kind: "resize"; from: Point; handle: Handle; original: CanvasObject; arrows: Attached[] }
  | { kind: "draw"; from: Point; type: ObjectType; object: CanvasObject | null };

export interface Press {
  pointerId: number;
  /** Screen position relative to the canvas, like every point passed in here. */
  point: Point;
  handle?: Handle;
  objectId?: string;
  shift?: boolean;
  middleButton?: boolean;
}

/**
 * Turns pointer input into store changes. It knows nothing about the DOM, so tests can drive it.
 * `heightForText` gives the height an object needs for its text, if it shows any.
 */
export function createGestures(store: CanvasStore, heightForText: (object: CanvasObject) => number | undefined) {
  let gesture: Gesture | null = null;
  let lastPoint: Point = { x: 0, y: 0 };
  let lastTap = { id: "", time: 0 };
  const pointers = new Map<number, Point>();

  function start(press: Press): Gesture | null {
    const s = store.getState();
    const from = toWorld(press.point, s.viewport);
    const tool = s.readOnly || s.spaceHeld || press.middleButton ? "hand" : s.tool;
    // Someone who may only look has no other tool, but can still select what they want to comment on.
    if (s.readOnly && !s.spaceHeld && !press.middleButton) return { kind: "pan", tap: press.point, objectId: press.objectId };
    if (tool === "hand") return { kind: "pan" };
    if (tool !== "select") {
      s.begin();
      return { kind: "draw", from, type: tool, object: null };
    }
    const original = s.objects[s.selected[0] ?? ""];
    if (press.handle && original) {
      s.begin();
      return { kind: "resize", from, handle: press.handle, original, arrows: attachedTo([original], s.objects) };
    }
    const id = press.objectId;
    if (!id) {
      const base = press.shift ? s.selected : [];
      s.select(base);
      return { kind: "marquee", from, base, dragged: false };
    }
    if (press.shift) {
      s.select(s.selected.includes(id) ? s.selected.filter((other) => other !== id) : [...s.selected, id]);
      return null;
    }
    const selected = s.selected.includes(id) ? s.selected : [id];
    s.select(selected);
    s.begin();
    // Decided once, when the drag starts, so a frame doesn't pick up what it passes over.
    const originals = withContents(selected.flatMap((selectedId) => s.objects[selectedId] ?? []), s.objects);
    return { kind: "move", from, tapped: id, originals, arrows: attachedTo(originals, s.objects), dragged: false };
  }

  /** Updates the current drag for a pointer at `point`. Also called when the view moves under it. */
  function drag(point: Point) {
    const g = gesture;
    if (!g || g.kind === "pan" || g.kind === "pinch") return;
    const s = store.getState();
    const to = toWorld(point, s.viewport);
    const [dx, dy] = [to.x - g.from.x, to.y - g.from.y];
    const farEnough = Math.hypot(dx, dy) * s.viewport.zoom >= DRAG_THRESHOLD;

    if (g.kind === "marquee") {
      if (!(g.dragged ||= farEnough)) return;
      const box = boxFromPoints(g.from, to);
      // A frame only if all of it is, or selecting notes inside a frame would select the frame too.
      const inside = Object.values(s.objects).filter((o) => (o.type === "frame" ? contains : overlaps)(box, boundsOf(o)));
      store.setState({ marquee: box, selected: [...new Set([...g.base, ...inside.map((o) => o.id)])] });
    } else if (g.kind === "move") {
      if (!(g.dragged ||= farEnough)) return;
      s.preview(Object.fromEntries(g.originals.map((o) => [o.id, { x: o.x + dx, y: o.y + dy }])));
      s.preview(followShapes(g.arrows, (id) => store.getState().objects[id]));
    } else if (g.kind === "resize") {
      s.preview({ [g.original.id]: resize(g.original, g.handle, dx, dy) });
      s.preview(followShapes(g.arrows, (id) => store.getState().objects[id]));
    } else if (g.type !== "sticky" && g.type !== "text") {
      const box = drawnBox(g.type, g.from, to);
      if (g.object) s.preview({ [g.object.id]: box });
      else if (farEnough) {
        g.object = s.build(g.type, box);
        s.preview({ [g.object.id]: g.object });
      }
    }
  }

  function finish(g: Gesture, point: Point, time: number) {
    const s = store.getState();
    if (g.kind === "pan") {
      if (g.tap) s.select(g.objectId ? [g.objectId] : []);
    } else if (g.kind === "marquee") {
      store.setState({ marquee: null });
    } else if (g.kind === "move") {
      s.commit();
      if (g.dragged) return;
      s.select([g.tapped]);
      // Detected here because the browser's dblclick is unreliable on touch screens.
      const isDouble = lastTap.id === g.tapped && time - lastTap.time < DOUBLE_TAP_MS;
      lastTap = isDouble ? { id: "", time: 0 } : { id: g.tapped, time };
      if (isDouble) s.startEdit(g.tapped);
    } else if (g.kind === "resize") {
      const object = s.objects[g.original.id];
      if (object && !usableBox(object.type, object)) return s.cancel();
      const height = object && heightForText(object);
      if (object && height !== undefined) s.preview({ [object.id]: fitResized(object, g.handle, height) });
      s.preview(followShapes(g.arrows, (id) => store.getState().objects[id]));
      s.commit();
    } else if (g.kind === "draw") {
      if (!s.pending) return;
      const at = toWorld(point, s.viewport);
      const drawn = g.object && s.objects[g.object.id];
      const object = drawn ?? s.build(g.type, defaultBox(g.type, at));
      s.preview({ [object.id]: { ...object, ...(usableBox(g.type, object) ?? defaultBox(g.type, at)) } });
      s.setTool("select");
      s.select([object.id]);
      if (g.type === "sticky" || g.type === "text") s.startEdit(object.id);
      else s.commit();
    }
  }

  /** Puts everything back as it was before the current drag. */
  function abandon() {
    if (gesture?.kind === "marquee") store.getState().select(gesture.base);
    store.getState().cancel();
    store.setState({ marquee: null });
  }

  return {
    press(press: Press) {
      pointers.set(press.pointerId, press.point);
      lastPoint = press.point;
      if (pointers.size === 1) gesture = start(press);
      else {
        // A second finger turns whatever was happening into a pinch.
        abandon();
        gesture = { kind: "pinch" };
      }
    },

    move(pointerId: number, point: Point) {
      const previous = pointers.get(pointerId);
      if (!previous) return;
      pointers.set(pointerId, point);
      lastPoint = point;
      const s = store.getState();
      if (gesture?.kind === "pan") {
        if (gesture.tap && Math.hypot(point.x - gesture.tap.x, point.y - gesture.tap.y) >= DRAG_THRESHOLD) gesture.tap = undefined;
        s.pan(point.x - previous.x, point.y - previous.y);
      } else if (gesture?.kind === "pinch") {
        const other = [...pointers].find(([id]) => id !== pointerId)?.[1];
        if (!other) return;
        const distance = (p: Point) => Math.max(1, Math.hypot(p.x - other.x, p.y - other.y));
        s.pan((point.x - previous.x) / 2, (point.y - previous.y) / 2);
        s.zoom(distance(point) / distance(previous), { x: (point.x + other.x) / 2, y: (point.y + other.y) / 2 });
      } else drag(point);
    },

    release(pointerId: number, point: Point, time: number) {
      if (!pointers.delete(pointerId)) return;
      // After a pinch, the finger still down does nothing until it is lifted too.
      if (gesture?.kind === "pinch" && pointers.size > 0) return;
      const g = gesture;
      gesture = null;
      if (g) finish(g, point, time);
    },

    /** The browser took the pointer away, for example for a system gesture. */
    lose(pointerId: number) {
      if (!pointers.delete(pointerId)) return;
      abandon();
      if (pointers.size === 0) gesture = null;
    },

    /** Stops a drag, drawing or box selection. Returns false if there was none. */
    escape(): boolean {
      if (!gesture || gesture.kind === "pan" || gesture.kind === "pinch") return false;
      abandon();
      gesture = null;
      return true;
    },

    /** Moves or zooms the view. An object being dragged stays under the pointer. */
    changeView(change: (state: ReturnType<CanvasStore["getState"]>) => void) {
      change(store.getState());
      drag(lastPoint);
    },
  };
}
