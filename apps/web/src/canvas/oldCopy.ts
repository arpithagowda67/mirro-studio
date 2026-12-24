import { countKnown } from "@mirro/board";
import { api } from "../lib/api.ts";
import type { LiveBoard } from "./live.ts";
import { isBlankText, readBoard } from "./storage.ts";
import type { CanvasObject } from "./types.ts";

// Boards used to be kept only in the browser. Such a copy is imported into the shared board only
// when the user asks for it, and it is deleted only when they ask for that too.

export interface OldCopy {
  /** Exactly what the browser has stored. */
  raw: string;
  /** Part of it can't be read. An import is all or nothing, so this copy can only be downloaded. */
  damaged: boolean;
  objects: CanvasObject[];
}

export interface ImportResult {
  added: number;
  known: number;
}

/** Without an answer for this long, the import counts as failed. Trying again is always safe. */
const TIMEOUT_MS = 60_000;

export function readOldCopy(key: string): OldCopy | null {
  const read = readBoard(key);
  if (read.status === "damaged") return { raw: read.raw, damaged: true, objects: [] };
  // Empty text elements were invisible.
  const objects = Object.values(read.entries).filter((object) => !isBlankText(object));
  return objects.length > 0 ? { raw: localStorage.getItem(key)!, damaged: false, objects } : null;
}

/** Whether the shared board already knows every object, so there is nothing left to import. */
export const isImported = (copy: OldCopy, live: LiveBoard) =>
  !copy.damaged && countKnown(live.document(), copy.objects.map(({ id }) => id)) === copy.objects.length;

export const importOldCopy = (boardId: string, { objects }: OldCopy) =>
  api<ImportResult>(`/boards/${boardId}/import`, "POST", { objects }, AbortSignal.timeout(TIMEOUT_MS));

/** Deletes the copy, unless it is no longer the one the user was shown. */
export function deleteOldCopy(key: string, copy: OldCopy): void {
  if (localStorage.getItem(key) === copy.raw) localStorage.removeItem(key);
}

const NAMES: Record<string, [one: string, many: string]> = {
  sticky: ["sticky note", "sticky notes"],
  text: ["text", "texts"],
  rect: ["rectangle", "rectangles"],
  ellipse: ["circle", "circles"],
  connector: ["arrow", "arrows"],
};

/** What is in the copy, such as "2 sticky notes, 1 arrow". */
export function describeCopy({ objects }: OldCopy): string {
  const counts = new Map<string, number>();
  for (const { type } of objects) {
    const kind = type in NAMES ? type : "other";
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  const names = (kind: string) => NAMES[kind] ?? ["other object", "other objects"];
  return [...counts].map(([kind, count]) => `${count} ${names(kind)[count === 1 ? 0 : 1]}`).join(", ");
}
