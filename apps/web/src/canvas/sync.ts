import { mergeChanges } from "./changes.ts";
import { drawable, isBlankText, parseBoard, readBoard, saveChanges, type SaveStatus } from "./storage.ts";
import type { CanvasStore } from "./store.ts";
import type { Changes } from "./types.ts";

const SAVE_DELAY_MS = 300;
/** Two tabs that save at the same moment find out well within this time. */
const CONFIRM_MS = 2000;

/**
 * Connects a canvas store to the browser's storage, and through it to other tabs on the same board.
 * Local edits go out as changes to single fields; other tabs' edits come in through `receive`.
 * A Yjs provider can take this file's place in Phase 4.
 */
export function connectStorage(store: CanvasStore, key: string, onStatus: (status: SaveStatus) => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** This tab's latest save, until another tab is known to have seen it. */
  let lastSave: { rev: string; changes: Changes; time: number } | null = null;

  function save() {
    clearTimeout(timer);
    const { unsaved, objects, setUnsaved } = store.getState();
    // Text that is still empty is kept back until something is typed.
    const isHeld = ([id]: [string, unknown]) => !!objects[id] && isBlankText(objects[id]);
    const ready = Object.entries(unsaved).filter((entry) => !isHeld(entry));
    if (ready.length === 0) return;
    const changes = Object.fromEntries(ready);
    const { status, rev } = saveChanges(key, changes, objects);
    // After a failure the changes stay in `unsaved`, so the next save tries them again.
    if (status === "saved") setUnsaved(Object.fromEntries(Object.entries(unsaved).filter(isHeld)));
    if (rev) lastSave = { rev, changes, time: Date.now() };
    onStatus(status);
  }

  /**
   * Two tabs can save at the same moment, before either sees the other's save, and the second
   * replaces the first. If another tab's save wasn't built on ours, put our changes back in the queue.
   */
  function restoreLostSave(raw: string) {
    const other = parseBoard(raw);
    if (!lastSave || other.status === "damaged") return;
    if (other.base !== lastSave.rev && Date.now() - lastSave.time < CONFIRM_MS) {
      const { unsaved, setUnsaved } = store.getState();
      setUnsaved(mergeChanges(lastSave.changes, unsaved));
      clearTimeout(timer);
      // A random delay, so that two tabs doing this don't collide again.
      timer = setTimeout(save, 50 + Math.random() * 250);
    }
    lastSave = null;
  }

  function refresh() {
    const stored = readBoard(key);
    if (stored.status === "damaged") onStatus("damaged");
    else if (Object.keys(stored.entries).length > 0) store.getState().receive(drawable(stored.entries));
  }

  const unsubscribe = store.subscribe((state, previous) => {
    if (state.unsaved === previous.unsaved || state.objects === previous.objects) return;
    clearTimeout(timer);
    timer = setTimeout(save, SAVE_DELAY_MS);
  });
  // The browser sends this event to every tab except the one that saved.
  // A null value means the storage was cleared; this tab keeps what it has.
  const onStorage = (event: StorageEvent) => {
    if (event.key !== key || event.newValue === null) return;
    restoreLostSave(event.newValue);
    refresh();
  };
  // Save before the tab goes to the background, and catch up when it returns.
  const onVisibility = () => (document.visibilityState === "hidden" ? save() : refresh());

  window.addEventListener("storage", onStorage);
  window.addEventListener("pagehide", save);
  document.addEventListener("visibilitychange", onVisibility);
  refresh();

  return {
    save,
    disconnect() {
      save();
      unsubscribe();
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("pagehide", save);
      document.removeEventListener("visibilitychange", onVisibility);
    },
  };
}
