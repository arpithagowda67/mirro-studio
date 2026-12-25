import * as Y from "yjs";
import { addObject, changeFields, countEdit, DELETED_BY, isDeletion, isPresent, objectsOf, readObject } from "./doc.ts";
import type { CanvasObject } from "./types.ts";

/**
 * How many different objects the board and the version may have together. On a small server, more would
 * take so long that people's browsers give up waiting for their edits to be saved.
 */
export const RESTORE_LIMIT = 3_000;
export const tooLargeToRestore = (count: number) =>
  `This is too large to restore: the board and this version have ${count.toLocaleString("en")} different objects together, and the limit is ${RESTORE_LIMIT.toLocaleString("en")}.`;

/** How many different objects two boards have together. */
export const countTogether = (a: readonly { id: string }[], b: readonly { id: string }[]) => new Set([...a, ...b].map(({ id }) => id)).size;

export interface RestoreResult {
  /** Objects that are on the board now and in the version, but looked different. */
  changed: number;
  /** Objects that were not in the version. They are deleted, like with the Delete key. */
  removed: number;
  /** Objects that had been deleted since, or whose creation had been undone. */
  returned: number;
}

/**
 * Makes the board look like an earlier version of it, as new edits on top of everything so far.
 *
 * ONLY THE SERVER may call this. It is the one place that takes away deletion marks of other people,
 * which the server refuses in every update from a browser. Objects are never replaced or added
 * again under another ID, so edits that others haven't sent yet still find the object they belong to.
 *
 * It stops after every `step` objects, so that the server can do other things in between. Until it has
 * finished, the document is neither the old nor the new board, so nobody else may use it.
 */
export function* restoreInSteps(doc: Y.Doc, version: readonly CanvasObject[], step = 100): Generator<void, RestoreResult> {
  const result: RestoreResult = { changed: 0, removed: 0, returned: 0 };
  const wanted = new Set(version.map(({ id }) => id));
  const others = [...objectsOf(doc).keys()].filter((id) => !wanted.has(id));
  for (let i = 0; i < others.length; i += step) {
    doc.transact(() => {
      for (const id of others.slice(i, i + step)) {
        // An object that this version of the program can't read isn't in any version either, so leave it alone.
        if (!readObject(doc, id)) continue;
        objectsOf(doc).get(id)!.set(DELETED_BY + String(doc.clientID), true);
        result.removed++;
      }
    });
    yield;
  }
  for (let i = 0; i < version.length; i += step) {
    doc.transact(() => version.slice(i, i + step).forEach((object) => restoreObject(doc, object, result)));
    yield;
  }
  return result;
}

function restoreObject(doc: Y.Doc, object: CanvasObject, result: RestoreResult): void {
  const { id, type: _type, text, ...fields } = object;
  const shared = objectsOf(doc).get(id);
  if (!shared) {
    // Objects are never erased from the document, so this shouldn't happen.
    addObject(doc, object);
    result.returned++;
    return;
  }
  const wasPresent = isPresent(doc, id);
  for (const field of [...shared.keys()]) if (isDeletion(field)) shared.delete(field);
  let changed = changeFields(shared, fields);
  const current = shared.get("text");
  if (current instanceof Y.Text && current.toString() !== text) {
    // As a whole, not just what differs. Otherwise words that someone types at the same moment
    // could end up in the middle of the restored ones.
    current.delete(0, current.length);
    current.insert(0, text);
    changed = true;
  }
  // Counting an edit also brings back an object whose creation was undone.
  if (changed || !wasPresent) countEdit(doc, id);
  if (!wasPresent) result.returned++;
  else if (changed) result.changed++;
}

/** The same without stopping, as a single change. */
export function restoreObjects(doc: Y.Doc, version: readonly CanvasObject[]): RestoreResult {
  return doc.transact(() => {
    const steps = restoreInSteps(doc, version);
    for (;;) {
      const { done, value } = steps.next();
      if (done) return value;
    }
  });
}
