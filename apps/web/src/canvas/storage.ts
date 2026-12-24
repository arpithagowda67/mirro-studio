import { applyChanges, reuseObjects } from "./changes.ts";
import { COLORS, OLD_COPY_TYPES, type CanvasObject, type Changes, type Objects } from "./types.ts";

// Before boards were shared, each browser kept its own copy, for one user and one board. The app only
// reads such copies now (see oldCopy.ts).

export const boardKey = (userId: string, boardId: string) => `mirro.board.${userId}.${boardId}`;
const backupPrefix = (key: string) => `${key}.damaged.`;

/** What is stored for a board. `base` is the revision this one was built on, so a lost update can be noticed. */
interface StoredBoard {
  rev: string;
  base: string | null;
  objects: unknown[];
}

export type ReadResult =
  /** `entries` also holds object types this version doesn't know, so that saving keeps them. */
  | { status: "ok"; entries: Objects; rev: string | null; base: string | null }
  /** `entries` is the part that can still be read; `raw` is the untouched original. */
  | { status: "damaged"; entries: Objects; raw: string };

export type SaveStatus = "saved" | "full" | "damaged";

const EMPTY: ReadResult = { status: "ok", entries: {}, rev: null, base: null };

const isKnownType = (type: unknown) => (OLD_COPY_TYPES as readonly unknown[]).includes(type);

/** True for a valid object, or for one of a newer type that can't be checked here. */
function isReadable(value: unknown): value is CanvasObject {
  if (!value || typeof value !== "object") return false;
  const o = value as Record<string, unknown>;
  if (typeof o.id !== "string" || typeof o.type !== "string") return false;
  if (!isKnownType(o.type)) return true;
  return (
    typeof o.text === "string" &&
    [o.x, o.y, o.w, o.h, o.z].every(Number.isFinite) &&
    (COLORS as readonly unknown[]).includes(o.color)
  );
}

export function parseBoard(raw: string | null): ReadResult {
  if (raw === null) return EMPTY;
  let board: Partial<StoredBoard> | null;
  try {
    board = JSON.parse(raw);
  } catch {
    return { status: "damaged", entries: {}, raw };
  }
  const list = board?.objects;
  if (!board || !Array.isArray(list)) return { status: "damaged", entries: {}, raw };
  const readable = list.filter(isReadable);
  const entries = Object.fromEntries(readable.map((o) => [o.id, o]));
  return readable.length === list.length
    ? { status: "ok", entries, rev: board.rev ?? null, base: board.base ?? null }
    : { status: "damaged", entries, raw };
}

export const isBlankText = (o: CanvasObject) => o.type === "text" && !o.text.trim();

/** The objects this version can draw. */
export const drawable = (entries: Objects): Objects =>
  Object.fromEntries(Object.entries(entries).filter(([, o]) => isKnownType(o.type) && !isBlankText(o)));

function write(key: string, entries: Objects, base: string | null): string {
  const rev = crypto.randomUUID();
  const board: StoredBoard = { rev, base, objects: Object.values(entries).filter((o) => !isBlankText(o)) };
  localStorage.setItem(key, JSON.stringify(board));
  return rev;
}

export function readBoard(key: string): ReadResult {
  try {
    return parseBoard(localStorage.getItem(key));
  } catch {
    // Storage is blocked. Saving will fail too, and that is what tells the user.
    return EMPTY;
  }
}

/**
 * Applies changes to whatever is stored now, so another tab's saved work and unknown objects stay.
 * Never writes over a damaged copy. `rev` is the new revision, or null if nothing needed writing.
 */
export function saveChanges(key: string, changes: Changes, objects: Objects): { status: SaveStatus; rev: string | null } {
  try {
    const raw = localStorage.getItem(key);
    const stored = parseBoard(raw);
    if (stored.status === "damaged") return { status: "damaged", rev: null };
    // Nothing is stored for a new board, or when the browser's data was cleared: write everything.
    const next = raw === null ? objects : reuseObjects(stored.entries, applyChanges(stored.entries, changes));
    return { status: "saved", rev: next === stored.entries ? null : write(key, next, stored.rev) };
  } catch {
    return { status: "full", rev: null };
  }
}

/** Replaces a damaged copy, after keeping the original under a second key. False if that failed. */
export function repairBoard(key: string, entries: Objects): boolean {
  try {
    const raw = localStorage.getItem(key);
    if (raw !== null) localStorage.setItem(backupPrefix(key) + Date.now(), raw);
    write(key, entries, null);
    return true;
  } catch {
    return false;
  }
}

/** Removes this user's copy of a deleted board, with any damaged originals. */
export function forgetBoard(userId: string, boardId: string) {
  const key = boardKey(userId, boardId);
  for (const name of Object.keys(localStorage)) {
    if (name === key || name.startsWith(backupPrefix(key))) localStorage.removeItem(name);
  }
}
