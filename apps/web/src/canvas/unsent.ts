import * as Y from "yjs";
import { fromBase64, toBase64 } from "@mirro/board";
import type { Objects } from "./types.ts";

// Edits that the server hasn't confirmed yet, kept in this browser. Each tab stores its own under a key of
// its own and removes them once they are saved. What is left over belongs to a tab that was closed or
// crashed, and the next tab that opens the board sends it.

const STORE_MS = 250;
const prefixOf = (userId: string, boardId: string) => `mirro.unsent:${userId}:${boardId}:`;

/** What is needed to tell the user which changes a restore has replaced in the meantime. */
interface Context {
  /** The latest restore that the tab knew of. */
  restore: string | null;
  /** The edited objects before and after those edits. */
  before: Objects;
  mine: Objects;
  ids: string[];
}
export interface Unsent extends Context {
  update: Uint8Array;
  forget(): void;
}

export function openUnsent(userId: string, boardId: string, context: () => Context, onKept: (kept: boolean) => void) {
  const prefix = prefixOf(userId, boardId);
  const own = prefix + crypto.randomUUID();
  let updates: Uint8Array[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let kept = false;

  function setKept(now: boolean) {
    if (kept === now) return;
    kept = now;
    onKept(now);
  }
  /** Returns whether everything is stored. */
  function store(): boolean {
    clearTimeout(timer);
    timer = undefined;
    if (updates.length === 0) return true;
    updates = [Y.mergeUpdates(updates)];
    try {
      localStorage.setItem(own, JSON.stringify({ ...context(), update: toBase64(updates[0]!) }));
      setKept(true);
    } catch {
      // Full or blocked. What an earlier edit has stored is still right, but not everything.
      setKept(false);
    }
    return kept;
  }

  return {
    add(update: Uint8Array) {
      updates.push(update);
      setKept(false);
      timer ??= setTimeout(store, STORE_MS);
    },
    store,
    /** Everything is saved, or was given up. */
    clear() {
      clearTimeout(timer);
      timer = undefined;
      updates = [];
      remove(own);
      setKept(false);
    },
    fromOtherTabs: (): Unsent[] => keysOf(prefix).flatMap((key) => (key === own ? [] : (read(key) ?? []))),
    /** Leaves what is stored for the next tab. */
    close() {
      store();
    },
  };
}

function read(key: string): Unsent | null {
  try {
    const { update, restore, before, mine, ids } = JSON.parse(localStorage.getItem(key)!);
    if (typeof update !== "string" || !Array.isArray(ids) || !before || !mine) return null;
    return { update: fromBase64(update), restore, before, mine, ids, forget: () => remove(key) };
  } catch {
    return null;
  }
}

function keysOf(prefix: string): string[] {
  try {
    return Object.keys(localStorage).filter((key) => key.startsWith(prefix));
  } catch {
    return [];
  }
}
function remove(key: string) {
  try {
    localStorage.removeItem(key);
  } catch {
    // Storage is blocked, so it isn't there either.
  }
}

/** Removes what is left of a deleted board. */
export const forgetUnsent = (userId: string, boardId: string) => keysOf(prefixOf(userId, boardId)).forEach(remove);
