import { createStore } from "zustand";
import { api } from "../lib/api.ts";
import type { CanvasObject, ObjectType } from "./types.ts";

export interface Comment {
  id: string;
  /** Null for a comment on the board as a whole. The object may have been deleted since. */
  objectId: string | null;
  /** The comment that started the thread, if this is a reply. */
  parentId: string | null;
  body: string;
  createdAt: string;
  edited: boolean;
  /** When the conversation was marked as resolved. Never set on a reply. */
  resolvedAt: string | null;
  author: { id: string; name: string; color: string };
  mentions: { id: string; name: string }[];
}

/** Someone who can open the board. */
export interface Member {
  id: string;
  name: string;
  email: string;
}

export interface Notification {
  id: string;
  type: "MENTION" | "REPLY";
  readAt: string | null;
  createdAt: string;
  board: { id: string; title: string };
  comment: { id: string; body: string; author: { name: string; color: string } } | null;
}

export interface NewComment {
  objectId: string | null;
  /** Makes it a reply, which is about the same object as the thread. */
  parentId?: string;
  body: string;
  mentions: string[];
}

/** The server sends no more than this. */
export const LIST_LIMIT = 500;

export const listComments = async (boardId: string, signal?: AbortSignal) =>
  (await api<{ comments: Comment[] }>(`/boards/${boardId}/comments`, "GET", undefined, signal)).comments;
/** The same `id` again does nothing, so a failed request can safely be repeated. */
export const addComment = (boardId: string, id: string, comment: NewComment) =>
  api(`/boards/${boardId}/comments`, "POST", { id, ...comment });

export const changeComment = (boardId: string, id: string, change: { body?: string; resolved?: boolean }) =>
  api(`/boards/${boardId}/comments/${id}`, "PATCH", change);
export const deleteComment = (boardId: string, id: string) => api(`/boards/${boardId}/comments/${id}`, "DELETE");

export interface Thread {
  first: Comment;
  replies: Comment[];
}
/** Puts replies under the comment they answer. One whose thread is too old to be in the list stands alone. */
export function threadsOf(comments: readonly Comment[]): Thread[] {
  const threads = new Map<string, Thread>();
  for (const comment of comments) {
    const thread = comment.parentId === null ? undefined : threads.get(comment.parentId);
    if (thread) thread.replies.push(comment);
    else threads.set(comment.id, { first: comment, replies: [] });
  }
  return [...threads.values()];
}

export const listNotifications = (signal?: AbortSignal) =>
  api<{ notifications: Notification[]; unread: number }>("/notifications", "GET", undefined, signal);
/** All of them without `ids`. */
export const markRead = (ids?: string[]) => api("/notifications/read", "POST", { ids });

/** Counts the comments that the open board has heard of, so that the bell can look at once. */
export const commentNews = createStore(() => 0);

const isWordPart = (char: string | undefined) => char !== undefined && /[\p{L}\p{N}_]/u.test(char);

/**
 * The people whose names follow an @ in the text. If several have the same name, only those in
 * `picked` count, because the text alone can't tell which one is meant.
 */
export function mentionsIn(text: string, members: readonly Member[], picked: ReadonlySet<string>): Member[] {
  const found = new Set<Member>();
  for (let at = text.indexOf("@"); at >= 0; at = text.indexOf("@", at + 1)) {
    // Not an email address.
    if (isWordPart(text[at - 1])) continue;
    const named = members.filter(({ name }) => {
      const end = at + 1 + name.length;
      return text.slice(at + 1, end).toLowerCase() === name.toLowerCase() && !isWordPart(text[end]);
    });
    // "@Ann Lee" is not also a mention of Ann.
    const longest = Math.max(...named.map(({ name }) => name.length));
    const meant = named.filter(({ name }) => name.length === longest);
    for (const member of meant) if (meant.length === 1 || picked.has(member.id)) found.add(member);
  }
  return [...found];
}

/** The name that is being typed after an @, and where that @ is. Null if there is none before the cursor. */
export function openMention(text: string, cursor: number): { start: number; query: string } | null {
  const start = text.lastIndexOf("@", cursor - 1);
  if (cursor === 0 || start < 0 || isWordPart(text[start - 1])) return null;
  const query = text.slice(start + 1, cursor);
  return query.length > 40 || query.includes("\n") ? null : { start, query };
}

export const matching = (members: readonly Member[], query: string): Member[] =>
  members.filter(({ name }) => ` ${name.toLowerCase()}`.includes(` ${query.toLowerCase()}`)).slice(0, 6);

const typeNames: Record<ObjectType, string> = {
  sticky: "Note", rect: "Rectangle", ellipse: "Ellipse", text: "Text", connector: "Arrow", frame: "Frame",
};
/** How a comment calls the object it is about. */
export function describeObject({ type, text }: CanvasObject): string {
  const words = text.trim().replace(/\s+/g, " ");
  const short = [...words].slice(0, 40).join("");
  return typeNames[type] + (words && ` “${short}${short.length < words.length ? "…" : ""}”`);
}
