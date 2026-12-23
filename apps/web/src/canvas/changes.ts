import type { CanvasObject, Change, Changes, Objects, ObjectFields } from "./types.ts";

// Pure functions for describing edits. An edit names only the fields it changes, so two people
// (or two tabs) can change different fields of the same object without undoing each other.

/** An edit with its reverse. */
export interface Step {
  undo: Changes;
  redo: Changes;
}

const isWhole = (change: Change | undefined): change is CanvasObject => !!change && "id" in change;

export function applyChanges(objects: Objects, changes: Changes): Objects {
  const next = { ...objects };
  for (const [id, change] of Object.entries(changes)) {
    const current = next[id];
    if (change === null) delete next[id];
    else if (isWhole(change)) next[id] = change;
    // Editing an object that someone else deleted does not bring it back.
    else if (current) next[id] = { ...current, ...change };
  }
  return next;
}

/** Combines two sets of changes into one that has the same effect as applying both in order. */
export function mergeChanges(first: Changes, second: Changes): Changes {
  const merged = { ...first };
  for (const [id, change] of Object.entries(second)) {
    const earlier = merged[id];
    if (change === null || isWhole(change) || earlier === undefined) merged[id] = change;
    else if (earlier !== null) merged[id] = { ...earlier, ...change };
  }
  return merged;
}

/** Adds changes, which are about to be applied to `objects`, to a step. */
export function record(step: Step, objects: Objects, changes: Changes): Step {
  const undo = { ...step.undo };
  const redo = { ...step.redo };
  for (const [id, change] of Object.entries(changes)) {
    const current = objects[id];
    const original = undo[id];
    if (change === null) {
      if (!current) continue;
      if (original === null) {
        // Added and deleted within the same step: nothing happened.
        delete undo[id];
        delete redo[id];
      } else {
        undo[id] = { ...current, ...original };
        redo[id] = null;
      }
    } else if (isWhole(change)) {
      if (original === undefined) undo[id] = current ?? null;
      else if (original && current) undo[id] = { ...current, ...original };
      redo[id] = change;
    } else if (current) {
      if (original !== null && !isWhole(original)) {
        const fields = Object.keys(change).map((field) => [field, current[field as keyof ObjectFields]]);
        undo[id] = { ...Object.fromEntries(fields), ...original };
      }
      redo[id] = { ...redo[id], ...change };
    }
  }
  return { undo, redo };
}

/** Removes what had no effect, such as a drag that ended where it began. Null if nothing is left. */
export function tidyStep(step: Step, objects: Objects): Step | null {
  const undo: Changes = {};
  const redo: Changes = {};
  for (const [id, after] of Object.entries(step.redo)) {
    const before = step.undo[id];
    if (before === undefined) continue;
    if (before === null || after === null) {
      // Skip an object that this step added and someone else has already deleted.
      if (before === null && !objects[id]) continue;
      [undo[id], redo[id]] = [before, after];
      continue;
    }
    if (!objects[id]) continue;
    const changed = Object.entries(after).filter(([field, value]) => before[field as keyof ObjectFields] !== value);
    if (changed.length === 0) continue;
    redo[id] = Object.fromEntries(changed);
    undo[id] = Object.fromEntries(changed.map(([field]) => [field, before[field as keyof ObjectFields]]));
  }
  return Object.keys(redo).length > 0 ? { undo, redo } : null;
}

const sameObject = (a: CanvasObject, b: CanvasObject) => {
  const keys = Object.keys(b) as (keyof CanvasObject)[];
  return keys.length === Object.keys(a).length && keys.every((key) => a[key] === b[key]);
};

/** Returns `next`, but reuses unchanged objects from `previous` so they don't render again. */
export function reuseObjects(previous: Objects, next: Objects): Objects {
  let same = Object.keys(previous).length === Object.keys(next).length;
  const result: Record<string, CanvasObject> = {};
  for (const [id, object] of Object.entries(next)) {
    const old = previous[id];
    const reuse = old !== undefined && sameObject(old, object);
    result[id] = reuse ? old : object;
    same &&= reuse;
  }
  return same ? previous : result;
}

/** Back to front. Equal z values are ordered by ID, so every browser draws the same order. */
export const byStackingOrder = (a: CanvasObject, b: CanvasObject) => a.z - b.z || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
