// What a browser and the server say to each other on the live connection (/api/live).
//
//   1. The browser sends `join` with its token, the board and what it already has.
//   2. The server answers `joined` with the role and what the server has, then sends what is missing.
//   3. The browser sends what the server is missing, and after that every edit as it happens.
//
// Text messages are the JSON below. Every binary message, either way, is one Yjs update. Only the first
// one after a `joined` that says `zipped` is compressed with gzip.
//
// Once let in, the browser may also send `presence`: where the user points, what they have selected and
// what they are dragging. The server passes it on in `people` and never saves it.

import type { Box, Color, ObjectType } from "./types.ts";

export type Role = "OWNER" | "EDITOR" | "COMMENTER" | "VIEWER";

/** `vector` is a Yjs state vector in base64: a short summary of what the sender already has. */
export interface JoinMessage {
  type: "join";
  token: string;
  boardId: string;
  vector: string;
  /** This browser understands `restored`. One that was opened before that existed must not get it. */
  hearsRestores?: boolean;
  /** The same for `comments`. */
  hearsComments?: boolean;
  /** The same for `closing`. */
  hearsClosing?: boolean;
  /** This browser can take a large board compressed. */
  unzips?: boolean;
}

/** The board was restored to an earlier version. */
export interface Restored {
  /** The version with the board as it was right before. Also identifies the restore. */
  id: string;
  /** Who did it, or null if that account is gone. */
  by: string | null;
  /** When the version was made that the board went back to. */
  to: string;
}

/** How an object looks while someone drags, resizes or draws it. Only the fields that change. */
export interface DragPreview extends Partial<Box> {
  id: string;
  /** Given for an object that is still being drawn, and so is not on the board yet. */
  type?: ObjectType;
  color?: Color;
}

export interface Presence {
  /** In world coordinates, or null when the pointer is not on the board. */
  cursor: { x: number; y: number } | null;
  /** IDs of the selected objects. */
  selected: string[];
  drag: DragPreview[];
}

/** One connection to the board. Someone with two tabs open is there twice. */
export interface Person extends Presence {
  id: string;
  name: string;
  color: string;
}
export type PersonChange = Partial<Person> & { id: string };

/** Names only what has changed since the last one. */
export interface PresenceMessage extends Partial<Presence> {
  type: "presence";
}

export const PRESENCE_LIMITS = {
  /** Larger selections are cut off at this. */
  selected: 200,
  /** Drags of more objects than this are not shown until they end. */
  drag: 100,
  /** In bytes. */
  message: 64 * 1024,
} as const;

export type ServerMessage =
  /**
   * `restored` is the latest restore, so that someone who was away finds out. With `zipped`, the next
   * binary message is compressed.
   */
  | { type: "joined"; role: Role; vector: string; restored?: Restored | null; zipped?: boolean }
  /** Comes right before the update with the restored board. */
  | ({ type: "restored" } & Restored)
  /** There is a new comment. What it says has to be asked for through the API. */
  | { type: "comments" }
  /**
   * The server is about to close the connection with this code. Proxies in between can hold back the
   * real close for a long time, and until it arrives the page would go on showing the board.
   */
  | { type: "closing"; code: number }
  /** Your role on the board has changed. */
  | { type: "role"; role: Role }
  /** Others on the board: everyone if `all`, otherwise only who came, changed something or left. */
  | { type: "people"; all: boolean; here: PersonChange[]; left: string[] }
  /** The first `count` updates sent on this connection are in the database. */
  | { type: "saved"; count: number };

/** Why the server closed the connection. */
export const CLOSE = {
  /** The server is restarting or had a problem. Reconnect, and send again whatever wasn't saved. */
  restarting: 1012,
  tryAgain: 1013,
  /** The message made no sense. */
  badMessage: 4400,
  /** The sign-in is missing, expired or was ended. */
  signedOut: 4401,
  /** An edit was sent by someone who may only read. It was not saved. */
  readOnly: 4403,
  /** The board doesn't exist, or this person can't open it (any more). */
  noAccess: 4404,
  /** The edit would have erased or replaced shared objects, or parts before it are missing. It was not saved. */
  conflict: 4409,
  /** The edit did something in another person's name, such as taking back their deletion. It was not saved. */
  forged: 4410,
  /** The edit would leave an object that makes no sense, such as one without a position. It was not saved. */
  invalid: 4422,
} as const;
export type CloseCode = (typeof CLOSE)[keyof typeof CLOSE];

export const toBase64 = (bytes: Uint8Array) => btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""));
export const fromBase64 = (text: string) => Uint8Array.from(atob(text), (char) => char.charCodeAt(0));
