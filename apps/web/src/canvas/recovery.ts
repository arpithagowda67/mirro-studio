import { createStore } from "zustand/vanilla";
import { isCanvasObject, zAbove, type Restored } from "@mirro/board";
import type { CanvasObject, Changes, ObjectFields, Objects } from "./types.ts";

// What a restore has replaced before it was saved. No version has it, so these reports hold the only
// copy. They stay in this browser until the user puts them away, whatever happens to the page. Each is
// stored under a key of its own, so that two tabs never overwrite each other's.

export type Field = keyof ObjectFields;
const FIELDS: readonly Field[] = ["text", "x", "y", "w", "h", "color", "z"];

export interface LostItem {
  /** The object as this user had it. */
  object: CanvasObject;
  /** The fields whose values were replaced, or "deleted" if the user had deleted it and it came back. */
  lost: Field[] | "deleted";
  /** The user has put it back. */
  done?: boolean;
}

export interface Report {
  id: string;
  /** Who restored the board, and to which moment. */
  by: string | null;
  to: string;
  /** When this was noticed. */
  at: string;
  items: LostItem[];
}

export interface RecoveryState {
  /** Oldest first. */
  reports: readonly Report[];
  /** Some reports couldn't be stored, so they are gone when this tab is closed. */
  onlyHere: boolean;
}

const prefixOf = (userId: string, boardId: string) => `mirro.recovery:${userId}:${boardId}:`;

/** Reports that the browser wouldn't store, by key. They outlive the page, but not the tab. */
const unstored = new Map<string, Report>();
export const hasUnstoredReports = () => unstored.size > 0;

/** Opens the reports of one user on one board. */
export function openRecovery(userId: string, boardId: string) {
  const prefix = prefixOf(userId, boardId);
  const state = createStore<RecoveryState>(() => read(prefix));
  const refresh = () => state.setState(read(prefix));

  function write(report: Report) {
    const key = prefix + report.id;
    unstored.set(key, report);
    // Others may fit now, too.
    for (const [key, report] of [...unstored]) {
      try {
        localStorage.setItem(key, JSON.stringify(report));
        unstored.delete(key);
      } catch {
        // Full or blocked. `onlyHere` tells the user.
      }
    }
    refresh();
  }
  const onStorage = ({ key }: StorageEvent) => {
    if (key === null || key.startsWith(prefix)) refresh();
  };
  if (typeof window !== "undefined") window.addEventListener("storage", onStorage);

  return {
    state,
    add(restored: Restored, items: LostItem[]) {
      write({ id: crypto.randomUUID(), by: restored.by, to: restored.to, at: new Date().toISOString(), items });
    },
    markDone(reportId: string, objectId: string) {
      const report = read(prefix).reports.find(({ id }) => id === reportId);
      if (report) write({ ...report, items: report.items.map((item) => (item.object.id === objectId ? { ...item, done: true } : item)) });
    },
    /** Only when the user asks for it. */
    dismiss(reportId: string) {
      forget(prefix + reportId);
      refresh();
    },
    close() {
      if (typeof window !== "undefined") window.removeEventListener("storage", onStorage);
    },
  };
}
export type Recovery = ReturnType<typeof openRecovery>;

function forget(key: string) {
  unstored.delete(key);
  try {
    localStorage.removeItem(key);
  } catch {
    // Storage is blocked, so it isn't there either.
  }
}

function read(prefix: string): RecoveryState {
  const found = new Map<string, Report>();
  try {
    for (const key of Object.keys(localStorage)) {
      // One that can't be read is left alone. A newer version of the program may have written it.
      const report = key.startsWith(prefix) && parse(localStorage.getItem(key));
      if (report) found.set(key, report);
    }
  } catch {
    // Storage is blocked.
  }
  let onlyHere = false;
  for (const [key, report] of unstored) {
    if (!key.startsWith(prefix)) continue;
    found.set(key, report);
    onlyHere = true;
  }
  return { reports: [...found.values()].sort((a, b) => (a.at < b.at ? -1 : 1)), onlyHere };
}

function parse(raw: string | null): Report | null {
  try {
    const report = JSON.parse(raw!) as Report;
    const fits =
      typeof report.id === "string" && typeof report.at === "string" && typeof report.to === "string" && Array.isArray(report.items) &&
      report.items.every(({ object, lost }) => isCanvasObject(object) && (lost === "deleted" || (Array.isArray(lost) && lost.every((f) => FIELDS.includes(f)))));
    return fits ? report : null;
  } catch {
    return null;
  }
}

/** Whether there is anything about this board to lose by deleting it. */
export const hasReports = (userId: string, boardId: string) => read(prefixOf(userId, boardId)).reports.length > 0;

/** The lost texts of all reports of a board, for when it can't be opened any more. */
export const storedText = (userId: string, boardId: string) => lostText(read(prefixOf(userId, boardId)).reports.flatMap(({ items }) => items));

/** Removes the reports of a deleted board. */
export function forgetReports(userId: string, boardId: string) {
  const prefix = prefixOf(userId, boardId);
  try {
    for (const key of Object.keys(localStorage)) if (key.startsWith(prefix)) localStorage.removeItem(key);
  } catch {
    // Storage is blocked, so there is nothing.
  }
  for (const key of [...unstored.keys()]) if (key.startsWith(prefix)) unstored.delete(key);
}

/**
 * What this user changed since everything was last saved (`before`), and doesn't see any more (`now`).
 * `mine` is the board as they had it.
 */
export function findLost(ids: Iterable<string>, before: Objects, mine: Objects, now: Objects): LostItem[] {
  return [...ids].flatMap((id): LostItem[] => {
    const [then, wanted, is] = [before[id], mine[id], now[id]];
    if (!wanted) return then && is ? [{ object: then, lost: "deleted" }] : [];
    const lost = FIELDS.filter((field) => wanted[field] !== then?.[field] && wanted[field] !== is?.[field]);
    return lost.length > 0 ? [{ object: wanted, lost }] : [];
  });
}

/** `before` with what has just arrived from others, which turned the board from `mine` into `now`. */
export function withOthersEdits(before: Objects, mine: Objects, now: Objects): Objects {
  const next: Record<string, CanvasObject> = { ...before };
  for (const id of new Set([...Object.keys(mine), ...Object.keys(now)])) {
    const [was, is] = [mine[id], now[id]];
    if (was === is) continue;
    if (!is) delete next[id];
    else if (!was || !next[id]) next[id] = is;
    else for (const field of FIELDS) if (was[field] !== is[field]) next[id] = { ...next[id]!, [field]: is[field] };
  }
  return next;
}

/**
 * The edit that brings back what was lost. If the object is gone, it becomes a new one, because the
 * deletion of the old one counts. Null if there is nothing to do.
 */
export function putBack({ object, lost }: LostItem, objects: Objects): Changes | null {
  const { id } = object;
  if (lost === "deleted") return objects[id] ? { [id]: null } : null;
  if (!objects[id]) {
    const top = Object.values(objects).reduce((max, { z }) => Math.max(max, z), 0);
    const copy = { ...object, id: crypto.randomUUID(), z: zAbove(top) };
    return { [copy.id]: copy };
  }
  // A position or a size is one decision, so both halves come back together.
  const fields = new Set(lost);
  for (const [a, b] of [["x", "y"], ["w", "h"]] as const) {
    if (fields.has(a) || fields.has(b)) fields.add(a).add(b);
  }
  return { [id]: Object.fromEntries([...fields].map((field) => [field, object[field]])) };
}

/** The lost texts, to copy. */
export const lostText = (items: readonly LostItem[]) =>
  items.flatMap(({ object, lost }) => (lost.includes("text") && object.text.trim()) || []).join("\n\n");

const names: [readonly Field[], string][] = [[["text"], "text"], [["x", "y"], "position"], [["w", "h"], "size"], [["color"], "colour"], [["z"], "order"]];
/** The lost fields in words, such as "text and colour". */
export function describeLost({ lost }: LostItem): string {
  if (lost === "deleted") return "deletion";
  const words = names.flatMap(([fields, name]) => (fields.some((field) => lost.includes(field)) ? name : []));
  return words.length > 1 ? `${words.slice(0, -1).join(", ")} and ${words.at(-1)}` : words[0]!;
}
