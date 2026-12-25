import * as Y from "yjs";
import { addObject, countEdit, HIDDEN_BY, isDeletion, isMark, isPresent, objectsOf, showObject, writeChanges, writeText } from "./doc.ts";
import type { Changes } from "./types.ts";

export interface StepResult {
  /**
   * - `done`: the step was reversed, as far as others' changes allow
   * - `replaced`: others have since replaced everything the step changed, so nothing happened
   * - `empty`: there was no step
   */
  status: "done" | "replaced" | "empty";
  /** Objects this step would have taken away, but which stay because someone else has edited them. */
  kept: string[];
}

interface StepOptions {
  /** Join the previous step, as for typing in one note or holding an arrow key. */
  extend?: boolean;
}

/**
 * Whether removing `item` would leave a field of an object without any value.
 *
 * Yjs reverses a change by first putting the older value back and then removing the newer one. But it
 * doesn't put the older one back if someone else changed the field at the same moment, and removes the
 * newer one all the same. The object would lose its colour or position, and the server would refuse it.
 * So the value stays if nothing has taken its place. A field that never had an older value may go,
 * and so may a deletion mark: removing that is how undo brings an object back.
 */
const wouldEmptyField = (item: Y.Item) =>
  item.parentSub !== null && !isDeletion(item.parentSub) && item.left !== null && item.parent instanceof Y.Map && item.parent._map.get(item.parentSub) === item;

/**
 * Undo and redo for one person's own edits on a board.
 *
 * Y.UndoManager ignores edits made by others and never overwrites a field that someone changed
 * later. Undoing a creation only hides the object, and gives way to others' edits, even those that
 * haven't arrived here yet. Redoing a deletion deletes again, exactly like the Delete key. Both are
 * marks in the document (see doc.ts).
 *
 * The history is kept in memory only: a refresh or a new tab starts with an empty one.
 */
export function createHistory(doc: Y.Doc) {
  const objects = objectsOf(doc);
  const origin = Symbol("my edits");
  const undoManager = new Y.UndoManager(objects, {
    trackedOrigins: new Set([origin]),
    // Steps are separated by `step`, never by the clock.
    captureTimeout: Infinity,
    deleteFilter: (item) => !wouldEmptyField(item),
  });

  function step(change: () => void, { extend = false }: StepOptions = {}) {
    if (!extend) undoManager.stopCapturing();
    doc.transact(change, origin);
  }

  function reverse(kind: "undo" | "redo"): StepResult {
    const stackName = kind === "undo" ? "undoStack" : "redoStack";
    const older = undoManager[stackName];
    const latest = older.pop();
    if (!latest) return { status: "empty", kept: [] };

    const edited = new Set<string>();
    const hidden = new Set<string>();
    const watch = (events: Y.YEvent<any>[]) => {
      for (const event of events) {
        const id = String(event.path[0]);
        const fields = [...event.keys.keys()];
        if (event.path.length > 1 || !fields.every(isMark)) edited.add(id);
        if (event.path.length === 1 && fields.includes(HIDDEN_BY) && event.target.get(HIDDEN_BY)) hidden.add(id);
      }
    };

    // When a step has no effect, Yjs goes on to reverse older ones until something changes. That
    // would undo work the person didn't ask about, so it only gets to see the latest step.
    undoManager[stackName] = [latest];
    objects.observeDeep(watch);
    let changed;
    try {
      changed = undoManager[kind]();
    } finally {
      objects.unobserveDeep(watch);
      undoManager[stackName] = older;
    }

    // Reversing a step edits objects too, so count it like any other edit. Not for an object that is
    // off the board, though: nobody can see that edit, so it shouldn't bring anything back.
    doc.transact(() => {
      for (const id of edited) if (isPresent(doc, id)) countEdit(doc, id);
    });
    return { status: changed ? "done" : "replaced", kept: [...hidden].filter((id) => isPresent(doc, id)) };
  }

  return {
    /** Applies changes as one undo step. */
    edit(changes: Changes, options?: StepOptions) {
      // New objects are added hidden and untracked. Showing them is the step, so undo hides them.
      const added = Object.values(changes).filter((change) => change && "id" in change && !objects.has(change.id));
      doc.transact(() => added.forEach((object) => addObject(doc, object as { id: string }, { hidden: true })));
      step(() => {
        for (const object of added) showObject(doc, (object as { id: string }).id);
        writeChanges(doc, changes);
      }, options);
    },
    /** Typing in one object: `before` is the text the person saw, `after` what they made of it. */
    type: (id: string, before: string, after: string, options?: StepOptions) =>
      step(() => writeText(doc, id, before, after), options),
    undo: () => reverse("undo"),
    redo: () => reverse("redo"),
    /** Takes back the latest step without leaving anything to redo. */
    cancel() {
      reverse("undo");
      undoManager.clear(false, true);
    },
    /**
     * Forgets every step. Needed after the board was restored to an earlier version: undoing an older
     * step on top of that could bring back text or objects that the restore has already brought back.
     */
    clear: () => undoManager.clear(),
    /** Identifies the latest step, to find out later whether it still is the latest. */
    latestStep: (): unknown => undoManager.undoStack.at(-1),
    canUndo: () => undoManager.canUndo(),
    canRedo: () => undoManager.canRedo(),
    destroy: () => undoManager.destroy(),
  };
}

export type History = ReturnType<typeof createHistory>;
