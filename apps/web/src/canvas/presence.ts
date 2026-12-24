import {
  PRESENCE_LIMITS,
  type DragPreview, type Person, type PersonChange, type Presence, type PresenceMessage,
} from "@mirro/board";
import { toWorld } from "./geometry.ts";
import type { LiveBoard } from "./live.ts";
import type { CanvasStore } from "./store.ts";
import type { Box, CanvasObject, Change, Objects } from "./types.ts";

// What people see of each other besides the board itself: cursors, selections and drags in progress.
// None of this is part of the document. It is never saved, and undo knows nothing about it.

/** At most one message per this time, and none at all while nothing changes. */
const SEND_MS = 50;
const BOX_FIELDS = ["x", "y", "w", "h"] as const;

/** Applies a message about others. People who didn't change stay the same object. */
export function updatePeople(people: readonly Person[], all: boolean, here: PersonChange[], left: string[]): Person[] {
  const next = new Map(all ? [] : people.map((person) => [person.id, person]));
  for (const id of left) next.delete(id);
  for (const change of here) {
    const person = next.get(change.id);
    // The first message about someone always has everything.
    if (person || change.name !== undefined) next.set(change.id, { ...person, ...change } as Person);
  }
  return [...next.values()];
}

export type Previews = ReadonlyMap<string, DragPreview>;

/** What others are dragging, by object. Returns `previous` if no drag has changed. */
export function previewsOf(people: readonly Person[], before: readonly Person[], previous: Previews): Previews {
  const drags = (list: readonly Person[]) => list.map((person) => person.drag).filter((drag) => drag.length > 0);
  const [now, old] = [drags(people), drags(before)];
  if (now.length === old.length && now.every((drag, i) => drag === old[i])) return previous;
  return new Map(now.flat().map((preview) => [preview.id, preview]));
}

/** The object as someone else is dragging it. */
export function withPreview(object: CanvasObject, preview: DragPreview | undefined): CanvasObject {
  if (!preview) return object;
  const { x = object.x, y = object.y, w = object.w, h = object.h } = preview;
  return { ...object, x, y, w, h };
}

/** Objects that others are drawing right now and that are not on the board yet. */
export const drawnByOthers = (previews: Previews, objects: Objects): CanvasObject[] =>
  [...previews.values()].flatMap(({ id, type, color, x, y, w, h }) =>
    objects[id] || !type || !color || x === undefined || y === undefined || w === undefined || h === undefined
      ? []
      : { id, type, color, x, y, w, h, z: Infinity, text: "" },
  );

const round = (value: number) => Math.round(value * 10) / 10;

/** Tells others what this user does, until the returned function is called. */
export function sharePresence(store: CanvasStore, live: LiveBoard): () => void {
  /** What the server knows, as JSON per field. Empty after reconnecting, so everything is sent again. */
  let sent: Partial<Record<keyof Presence, string>> = {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastSent = 0;
  let dragged: [string, Change][] = [];

  /**
   * A drag is shown to others until the server has confirmed its result. They have received the real
   * edit by then, so the object doesn't jump back in between.
   */
  function currentDrag(): DragPreview[] {
    const { pending, editingId, unsaved, objects } = store.getState();
    if (pending && !editingId) dragged = Object.entries(unsaved);
    else if (!live.state.getState().unsaved) dragged = [];
    if (dragged.length > PRESENCE_LIMITS.drag) return [];
    return dragged.flatMap(([id, change]) => {
      const object = objects[id];
      if (!object || !change) return [];
      const isNew = "id" in change;
      const box: Partial<Box> = {};
      for (const field of BOX_FIELDS) if (field in change) box[field] = round(object[field]);
      return { id, ...box, ...(isNew && { type: object.type, color: object.color }) };
    });
  }

  function current(): Presence {
    const { pointer, viewport, selected } = store.getState();
    const at = pointer && toWorld(pointer, viewport);
    return {
      cursor: at && { x: round(at.x), y: round(at.y) },
      selected: selected.slice(0, PRESENCE_LIMITS.selected),
      drag: currentDrag(),
    };
  }

  function send(presence: Presence) {
    if (!live.state.getState().connected) return void (sent = {});
    const message: PresenceMessage = { type: "presence" };
    for (const field of ["cursor", "selected", "drag"] as const) {
      const json = JSON.stringify(presence[field]);
      if (sent[field] === json) continue;
      sent[field] = json;
      Object.assign(message, { [field]: presence[field] });
    }
    if (Object.keys(message).length > 1) live.sendPresence(message);
  }

  /** Reads the state when it sends, not when something changes, so steps in between cost nothing. */
  function schedule() {
    timer ??= setTimeout(() => {
      timer = undefined;
      lastSent = Date.now();
      send(current());
    }, Math.max(0, lastSent + SEND_MS - Date.now()));
  }

  const stops = [store.subscribe(schedule), live.state.subscribe((state) => {
    if (!state.connected) sent = {};
    schedule();
  })];
  schedule();
  return () => {
    for (const stop of stops) stop();
    clearTimeout(timer);
    // The board may stay connected in the background, but the user is no longer on it.
    send({ cursor: null, selected: [], drag: [] });
  };
}

/** Shows others in the store, until the returned function is called. */
export function followPeople(store: CanvasStore, live: LiveBoard): () => void {
  const show = (people: readonly Person[]) => {
    const { people: before, previews } = store.getState();
    if (people !== before) store.setState({ people, previews: previewsOf(people, before, previews) });
  };
  show(live.people.getState());
  return live.people.subscribe(show);
}
