import * as Y from "yjs";
import { createHistory, readObjects, type CanvasObject, type Changes } from "../src/index.ts";

export const note = (id: string, fields: Partial<CanvasObject> = {}): CanvasObject => ({
  id, type: "sticky", x: 0, y: 0, w: 200, h: 200, z: 1, text: "", color: "yellow", ...fields,
});

/** One person's browser: their own copy of the board and their own undo history. */
export function openBoard() {
  const doc = new Y.Doc();
  const history = createHistory(doc);
  return {
    doc,
    history,
    get objects() {
      return readObjects(doc);
    },
    text: (id: string) => readObjects(doc)[id]?.text,
    edit: (changes: Changes, options?: { extend?: boolean }) => history.edit(changes, options),
    /** Types so that the note reads `after`, having seen what it says now. */
    type: (id: string, after: string, options?: { extend?: boolean }) =>
      history.type(id, readObjects(doc)[id]?.text ?? "", after, options),
  };
}
export type Browser = ReturnType<typeof openBoard>;

/** Sends each browser what it is missing, as the server will after a reconnect. */
export function sync(...browsers: Browser[]) {
  for (const from of browsers) {
    for (const to of browsers) {
      if (from !== to) Y.applyUpdate(to.doc, Y.encodeStateAsUpdate(from.doc, Y.encodeStateVector(to.doc)), "network");
    }
  }
}

/** A slow connection from one browser to another: updates wait until `deliver` is called. */
export function slowLink(from: Browser, to: Browser) {
  const waiting: Uint8Array[] = [];
  from.doc.on("update", (update: Uint8Array, origin: unknown) => {
    if (origin !== "network") waiting.push(update);
  });
  return {
    waiting,
    /** Delivers some updates, all by default. `pick` chooses which waiting one goes next. */
    deliver(count = Infinity, pick: (length: number) => number = () => 0) {
      for (let i = 0; i < count && waiting.length > 0; i++) {
        const [update] = waiting.splice(pick(waiting.length), 1);
        Y.applyUpdate(to.doc, update!, "network");
      }
    },
  };
}
