import { baseUrl } from "../lib/api.ts";
import { useSession } from "../lib/session.ts";
import { userIdOf } from "../lib/token.ts";
import { createLiveBoard, type LiveBoard } from "./live.ts";
import { hasUnstoredReports } from "./recovery.ts";

/** How long an unused board stays connected, so that coming straight back doesn't load it again. */
const LINGER_MS = 1000;

interface OpenBoard {
  live: LiveBoard;
  users: number;
  /** Ends the wait for the board to be no longer needed. */
  stopWaiting?: () => void;
}
const boards = new Map<string, OpenBoard>();

/** Whether a part of the page's address can be a board. If not, there is nothing to connect to. */
export const isBoardId = (text: string | undefined): text is string => text !== undefined && /^[0-9a-f-]{36}$/.test(text);

const liveUrl = () => new URL(`${baseUrl}/api/live`, location.href).href.replace(/^http/, "ws");

/**
 * The live connection to a board. A board that is left with unsaved edits stays connected in the
 * background until they are saved, so going to another page loses nothing.
 */
export function getLiveBoard(userId: string, boardId: string): LiveBoard {
  const key = `${userId}:${boardId}`;
  const existing = boards.get(key);
  if (existing && !existing.live.state.getState().ended) return existing.live;
  const live = createLiveBoard({
    userId,
    boardId,
    url: liveUrl(),
    // Never join as someone else who has signed in since.
    getToken() {
      const { token } = useSession.getState();
      return token && userIdOf(token) === userId ? token : null;
    },
  });
  const entry: OpenBoard = { live, users: 0 };
  boards.set(key, entry);
  closeWhenDone(key, entry);
  return live;
}

/** Keeps a board open while it is on screen. Returns the function to call when it no longer is. */
export function holdLiveBoard(live: LiveBoard): () => void {
  const [key, entry] = [...boards].find(([, open]) => open.live === live)!;
  entry.users++;
  entry.stopWaiting?.();
  return () => {
    if (--entry.users === 0) closeWhenDone(key, entry);
  };
}

function closeWhenDone(key: string, entry: OpenBoard) {
  const { state } = entry.live;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const check = () => {
    clearTimeout(timer);
    const { unsaved, ended } = state.getState();
    if (unsaved && !ended) return;
    timer = setTimeout(() => {
      entry.stopWaiting?.();
      entry.live.close();
      if (boards.get(key) === entry) boards.delete(key);
    }, LINGER_MS);
  };
  const unsubscribe = state.subscribe(check);
  entry.stopWaiting = () => {
    clearTimeout(timer);
    unsubscribe();
    entry.stopWaiting = undefined;
  };
  check();
}

/** Whether closing the tab or signing out would lose something. */
export const hasUnsavedEdits = () => hasUnstoredReports() || [...boards.values()].some(({ live }) => live.state.getState().unsaved);

// Edits that aren't saved yet exist only in this tab.
window.addEventListener("beforeunload", (event) => {
  if (hasUnsavedEdits()) event.preventDefault();
});
