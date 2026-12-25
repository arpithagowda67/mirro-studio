import * as Y from "yjs";
import { editText } from "./text.ts";
import { isCanvasObject, OBJECT_TYPES, type CanvasObject, type Changes, type Objects } from "./types.ts";

// The shared document of one board:
//
//   objects: Y.Map   object ID -> Y.Map of that object's fields, with `text` as a Y.Text
//   edits:   Y.Map   object ID -> Y.Map of session -> how many edits that session made to it
//
// Each field is a separate entry, so two people can change different fields of one object.
//
// Objects are never erased from the document, only marked, because Yjs discards whatever arrives for
// something erased. An object can be off the board for two reasons, each with its own field:
//
//   deletedBy:<session>  That session deleted it. This always wins: no edit, however late, brings it
//                        back. Only the same session's undo takes the mark away, or the server when it
//                        restores an earlier version (see restore.ts). Every session has its
//                        own mark, so nothing another person does at the same moment can replace it.
//   hiddenBy             The session that created it has undone that. This gives way to anyone else's
//                        edit, so that undo can't destroy work its author hadn't received yet.
//
// `edits` is outside `objects`, so that undo can never lower a count.

type SharedObject = Y.Map<unknown>;
/** One open copy of the document: one browser tab, or the server. */
type Session = string;

export const HIDDEN_BY = "hiddenBy";
export const DELETED_BY = "deletedBy:";
export const isDeletion = (field: string) => field.startsWith(DELETED_BY);
/** Whether a field only says if the object is on the board, and isn't part of its content. */
export const isMark = (field: string) => field === HIDDEN_BY || isDeletion(field);

export const objectsOf = (doc: Y.Doc) => doc.getMap<SharedObject>("objects");
const editsOf = (doc: Y.Doc) => doc.getMap<Y.Map<number>>("edits");
const sessionOf = (doc: Y.Doc): Session => String(doc.clientID);

/** Whether the object is on the board. */
export function isPresent(doc: Y.Doc, id: string): boolean {
  const shared: unknown = objectsOf(doc).get(id);
  if (!shared) return false;
  if (!(shared instanceof Y.Map)) return true;
  if ([...shared.keys()].some(isDeletion)) return false;
  const creator = shared.get(HIDDEN_BY);
  return !creator || [...(editsOf(doc).get(id)?.keys() ?? [])].some((session) => session !== creator);
}

/** Notes that this session has edited the object. Call it in the same transaction as the edit. */
export function countEdit(doc: Y.Doc, id: string): void {
  const edits = editsOf(doc);
  if (!edits.has(id)) edits.set(id, new Y.Map<number>());
  const counts = edits.get(id)!;
  counts.set(sessionOf(doc), (counts.get(sessionOf(doc)) ?? 0) + 1);
}

/** Reads one object as plain data. Null if it is off the board or this version can't draw it. */
export function readObject(doc: Y.Doc, id: string): CanvasObject | null {
  const shared: unknown = objectsOf(doc).get(id);
  if (!(shared instanceof Y.Map) || !isPresent(doc, id)) return null;
  const fields = Object.entries(shared.toJSON()).filter(([field]) => !isMark(field));
  const object = { ...Object.fromEntries(fields), id };
  return isCanvasObject(object) ? object : null;
}

/** Follows the highest z of a document, because reading every object for each new one is slow on a large board. */
class HighestZ {
  readonly #doc: Y.Doc;
  /** The z of every object that is on the board. */
  readonly #all = new Map<string, number>();
  #top = 0;
  /** What was highest has gone or moved down, so the next one has to be looked up. */
  #outdated = false;

  constructor(doc: Y.Doc) {
    this.#doc = doc;
    this.#update(objectsOf(doc).keys());
    onObjectsChanged(doc, (ids) => this.#update(ids));
  }

  #update(ids: Iterable<string>) {
    for (const id of ids) {
      const before = this.#all.get(id);
      const shared: unknown = objectsOf(this.#doc).get(id);
      const z = shared instanceof Y.Map && isPresent(this.#doc, id) ? shared.get("z") : undefined;
      if (typeof z === "number") this.#all.set(id, z);
      else this.#all.delete(id);
      if (typeof z === "number" && z >= this.#top) {
        this.#top = z;
        this.#outdated = false;
      } else if (before === this.#top) this.#outdated = true;
    }
  }

  get(): number {
    if (this.#outdated) {
      this.#top = 0;
      for (const z of this.#all.values()) if (z > this.#top) this.#top = z;
      this.#outdated = false;
    }
    return this.#top;
  }
}
const highest = new WeakMap<Y.Doc, HighestZ>();

/**
 * The highest z on the board, or 0. New objects go above it. Within a transaction, this is what it
 * was when the transaction began.
 */
export function topZ(doc: Y.Doc): number {
  let top = highest.get(doc);
  if (!top) highest.set(doc, (top = new HighestZ(doc)));
  return top.get();
}

/**
 * The z for something new that goes `steps` above `top`. Never more than the server stores, or one
 * object at the limit would keep everybody from adding another. Objects at the limit share it, and
 * are then ordered by ID.
 */
export const zAbove = (top: number, steps = 1) => Math.min(top + steps, LIMITS.coordinate);

/** Every object that is on the board and that this version can draw. */
export function readObjects(doc: Y.Doc): Objects {
  const objects: Record<string, CanvasObject> = {};
  for (const id of objectsOf(doc).keys()) {
    const object = readObject(doc, id);
    if (object) objects[id] = object;
  }
  return objects;
}

/** Adds an object. A `hidden` one appears once `showObject` is called. */
export function addObject(doc: Y.Doc, { id, ...fields }: { id: string }, { hidden = false } = {}): void {
  const shared: SharedObject = new Y.Map();
  for (const [name, value] of Object.entries(fields)) {
    shared.set(name, name === "text" && typeof value === "string" ? new Y.Text(value) : value);
  }
  shared.set(HIDDEN_BY, hidden && sessionOf(doc));
  objectsOf(doc).set(id, shared);
  countEdit(doc, id);
}

export const showObject = (doc: Y.Doc, id: string) => void objectsOf(doc).get(id)?.set(HIDDEN_BY, false);

/** Returns whether anything changed. */
export function changeFields(shared: SharedObject, fields: Record<string, unknown>): boolean {
  let changed = false;
  for (const [name, value] of Object.entries(fields)) {
    const current = shared.get(name);
    if (value === undefined || (current instanceof Y.Text ? current.toString() : current) === value) continue;
    changed = true;
    if (current instanceof Y.Text) editText(current, current.toString(), String(value));
    else shared.set(name, value);
  }
  // A position is one decision. Writing both halves means that when two people move an object at
  // once, or one undoes, it lands where someone put it and not at one person's x and the other's y.
  if (changed && (fields.x !== undefined || fields.y !== undefined)) {
    for (const axis of ["x", "y"]) shared.set(axis, fields[axis] ?? shared.get(axis));
  }
  return changed;
}

/** Applies changes field by field. Changing an object that is no longer on the board does nothing. */
export function writeChanges(doc: Y.Doc, changes: Changes): void {
  doc.transact(() => {
    for (const [id, change] of Object.entries(changes)) {
      const shared = objectsOf(doc).get(id);
      if (!shared) {
        if (change && "id" in change) addObject(doc, change);
      } else if (isPresent(doc, id)) {
        if (change === null) shared.set(DELETED_BY + sessionOf(doc), true);
        else {
          const { id: _id, type: _type, ...fields } = change as Partial<CanvasObject>;
          if (changeFields(shared, fields)) countEdit(doc, id);
        }
      }
    }
  });
}

/** One person's typing in an object: `before` is the text they saw, `after` what they made of it. */
export function writeText(doc: Y.Doc, id: string, before: string, after: string): void {
  const text = objectsOf(doc).get(id)?.get("text");
  if (!(text instanceof Y.Text) || before === after || !isPresent(doc, id)) return;
  doc.transact(() => {
    editText(text, before, after);
    countEdit(doc, id);
  });
}

/**
 * Adds objects from a browser's old local copy and returns how many were new. Skips every ID the
 * document already knows, so it never changes a shared object, never brings back a deleted one, and
 * is harmless to run again.
 */
export function importObjects(doc: Y.Doc, local: Iterable<{ id: string }>): number {
  let added = 0;
  doc.transact(() => {
    for (const object of local) {
      if (objectsOf(doc).has(object.id)) continue;
      addObject(doc, object);
      added++;
    }
  });
  return added;
}

/** How many of these objects the document knows, including deleted ones. An import skips those. */
export const countKnown = (doc: Y.Doc, ids: string[]) => ids.filter((id) => objectsOf(doc).has(id)).length;

/** What a change did, as far as the server has to judge it. */
export interface Review {
  /** It erased or replaced a whole object, its type, its text or its edit counts. This package never does. */
  damage: boolean;
  /**
   * Every session in whose name it did something: wrote to the document at all, deleted an object or
   * took that back, counted an edit, or hid or showed an object (which only its creator does).
   */
  actedAs: Set<Session>;
  /** The sessions among them that had never written anything before. */
  started: Set<Session>;
  /** The IDs of the objects it changed. */
  touched: Set<string>;
}

/**
 * Watches the document, and returns a function that reviews what has changed since the last call.
 * Marks and edit counts are ordinary fields, and session numbers are chosen by whoever writes. So
 * the server must check that `actedAs` holds only sessions of the person who sent the change.
 */
export function reviewChanges(doc: Y.Doc): () => Review {
  const blank = (): Review => ({ damage: false, actedAs: new Set(), started: new Set(), touched: new Set() });
  let review = blank();
  const actAs = (session: unknown) => review.actedAs.add(String(session));

  /** `field` of an object was added, replaced or removed. */
  function reviewField(object: SharedObject, field: string) {
    if (isDeletion(field)) actAs(field.slice(DELETED_BY.length));
    if (field !== HIDDEN_BY) return;
    actAs(object._item!.id.client);
    const creator = object.get(HIDDEN_BY);
    if (creator !== false) actAs(creator);
  }
  const isLoss = (event: Y.YEvent<any>, key: string) => event.keys.get(key)!.action !== "add";

  objectsOf(doc).observeDeep((events) => {
    for (const event of events) {
      if (event.path.length > 0) review.touched.add(String(event.path[0]));
      for (const key of event.keys.keys()) {
        if (event.path.length === 0) {
          review.touched.add(key);
          if (isLoss(event, key)) review.damage = true;
          // Yjs reports a new object as a whole, not its fields.
          const added: unknown = objectsOf(doc).get(key);
          if (added instanceof Y.Map) for (const field of added.keys()) reviewField(added, field);
        } else if (event.path.length === 1) {
          if ((key === "text" || key === "type") && isLoss(event, key)) review.damage = true;
          reviewField(event.target as SharedObject, key);
        }
      }
    }
  });
  editsOf(doc).observeDeep((events) => {
    for (const event of events) {
      for (const id of event.path.length > 0 ? [event.path[0]] : event.keys.keys()) review.touched.add(String(id));
      for (const key of event.keys.keys()) {
        if (event.path.length === 0) {
          if (isLoss(event, key)) review.damage = true;
          const added: unknown = editsOf(doc).get(key);
          if (added instanceof Y.Map) for (const session of added.keys()) actAs(session);
        } else {
          if (event.keys.get(key)!.action === "delete") review.damage = true;
          actAs(key);
        }
      }
    }
  });
  doc.on("afterTransaction", ({ beforeState, afterState }: Y.Transaction) => {
    for (const [client, clock] of afterState) {
      const before = beforeState.get(client) ?? 0;
      if (clock === before) continue;
      actAs(client);
      if (before === 0) review.started.add(String(client));
    }
  });

  return () => {
    const done = review;
    review = blank();
    return done;
  };
}

/** Limits for what the server stores. Far beyond what the app makes, so only broken programs meet them. */
export const LIMITS = { id: 100, type: 40, coordinate: 1e9, text: 50_000, object: 200_000 };

/**
 * Whether an object makes enough sense to store. Types this version doesn't know only have to be of
 * a reasonable size, because a newer version may know them.
 */
export function isAcceptable(doc: Y.Doc, id: string): boolean {
  const shared: unknown = objectsOf(doc).get(id);
  if (!(shared instanceof Y.Map) || id.length === 0 || id.length > LIMITS.id) return false;
  const type: unknown = shared.get("type");
  if (typeof type !== "string" || type.length === 0 || type.length > LIMITS.type) return false;
  const object = { ...shared.toJSON(), id };
  try {
    if (JSON.stringify(object).length > LIMITS.object) return false;
  } catch {
    return false;
  }
  if (!(OBJECT_TYPES as readonly string[]).includes(type)) return true;
  const text: unknown = shared.get("text");
  return (
    text instanceof Y.Text &&
    text.length <= LIMITS.text &&
    isCanvasObject(object) &&
    [object.x, object.y, object.w, object.h, object.z].every((value) => Math.abs(value) <= LIMITS.coordinate)
  );
}

/** Whether the document holds nothing besides the two maps described at the top. */
export const hasOnlyKnownParts = (doc: Y.Doc) => [...doc.share.keys()].every((name) => name === "objects" || name === "edits");

/** Calls `report` after every change with the IDs of the objects that may look different now. */
export function onObjectsChanged(doc: Y.Doc, report: (ids: Set<string>) => void): void {
  let ids = new Set<string>();
  const collect = (events: Y.YEvent<any>[]) => {
    for (const event of events) {
      if (event.path.length > 0) ids.add(String(event.path[0]));
      else for (const id of event.keys.keys()) ids.add(id);
    }
  };
  objectsOf(doc).observeDeep(collect);
  editsOf(doc).observeDeep(collect);
  doc.on("afterTransaction", () => {
    if (ids.size === 0) return;
    const changed = ids;
    ids = new Set();
    report(changed);
  });
}
