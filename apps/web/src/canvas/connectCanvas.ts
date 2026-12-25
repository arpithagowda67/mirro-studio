import type { LiveBoard } from "./live.ts";
import { followPeople, sharePresence } from "./presence.ts";
import { createCanvasStore, type CanvasStore } from "./store.ts";

/** A canvas store that shows and edits a live board. The board must have been loaded. */
export const createLiveCanvas = (live: LiveBoard): CanvasStore =>
  createCanvasStore(live.shared.objects(), !live.state.getState().editable, live.shared);

/** Passes on others' edits, cursors and drags, this user's own to them, and changes of role. Returns the function that stops it. */
export function connectCanvas(store: CanvasStore, live: LiveBoard): () => void {
  const follow = () => store.getState().setReadOnly(!live.state.getState().editable);
  const stopObjects = live.onObjects((objects) => store.getState().receive(objects));
  const stopState = live.state.subscribe((now, before) => {
    follow();
    if (now.restored && now.restored !== before.restored) store.getState().forgetSteps();
  });
  // Catch up with what happened before this was connected.
  follow();
  store.getState().receive(live.shared.objects());
  const stopPeople = followPeople(store, live);
  const stopSharing = sharePresence(store, live);
  return () => {
    // Finish what was being typed or dragged, as it would be after clicking elsewhere.
    store.getState().finishEdit();
    store.getState().commit();
    stopSharing();
    stopPeople();
    stopObjects();
    stopState();
  };
}
