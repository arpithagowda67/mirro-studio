import { api } from "../lib/api.ts";
import type { CanvasObject } from "./types.ts";

export interface Version {
  id: string;
  kind: "AUTO" | "MANUAL" | "BEFORE_RESTORE";
  name: string | null;
  createdAt: string;
  createdBy: string | null;
  /** Everyone who edited the board since the version before. */
  contributors: string[];
  objectCount: number;
  /** Only for BEFORE_RESTORE: when the version was made that the board was restored to. */
  restoredTo: string | null;
}

const path = (boardId: string, id?: string) => `/boards/${boardId}/versions${id ? `/${id}` : ""}`;

export const listVersions = async (boardId: string, signal?: AbortSignal) =>
  (await api<{ versions: Version[] }>(path(boardId), "GET", undefined, signal)).versions;
export const openVersion = (boardId: string, id: string, signal?: AbortSignal) =>
  api<{ version: Version; objects: CanvasObject[] }>(path(boardId, id), "GET", undefined, signal);
/** The same `id` again does nothing, so a failed request can safely be repeated. */
export const saveVersion = (boardId: string, id: string, name: string) => api(path(boardId), "POST", { id, name });
export const deleteVersion = (boardId: string, id: string) => api(path(boardId, id), "DELETE");
/** The same `restoreId` again does nothing. `beforeId` is null if the board already looked like that. */
export const restoreVersion = (boardId: string, id: string, restoreId: string) =>
  api<{ beforeId: string | null }>(`${path(boardId, id)}/restore`, "POST", { restoreId });

export function when(iso: string): string {
  const date = new Date(iso);
  const time = date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  if (date.toDateString() === new Date().toDateString()) return `today, ${time}`;
  const year = date.getFullYear() === new Date().getFullYear() ? undefined : "numeric";
  return `${date.toLocaleDateString(undefined, { day: "numeric", month: "short", year })}, ${time}`;
}
