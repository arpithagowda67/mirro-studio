import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import type { Logger } from "pino";
import { WebSocketServer, type RawData, type WebSocket } from "ws";
import type * as Y from "yjs";
import { z } from "zod";
import {
  CLOSE, COLORS, fromBase64, OBJECT_TYPES, PRESENCE_LIMITS,
  type CanvasObject, type CloseCode, type JoinMessage, type PresenceMessage, type ServerMessage,
} from "@mirro/board";
import type { PrismaClient } from "@mirro/db";
import { expiryOf, type TokenService } from "../auth/tokens.ts";
import { HttpError } from "../errors.ts";
import {
  Room, RoomFailed, type Connection, type ImportResult, type Requester, type RestoreAnswer, type RestoreSource,
} from "./room.ts";

export const LIVE_PATH = "/api/live";
const MAX_MESSAGE = 5 * 1024 * 1024;
/** Stop reading from a browser while this much of what it sent is not saved yet. */
const MAX_UNSAVED = 5 * 1024 * 1024;
/** Disconnect a browser that has this much left to receive. It catches up when it reconnects. */
const MAX_UNSENT = 10 * 1024 * 1024;
/** With this much left to receive, a browser gets no cursors and drags until it has caught up. */
const MAX_BEHIND = 256 * 1024;

const joinMessage = z.object({
  type: z.literal("join"),
  token: z.string().max(4096),
  boardId: z.uuid(),
  vector: z.base64(),
  hearsRestores: z.boolean().optional(),
  hearsComments: z.boolean().optional(),
  hearsClosing: z.boolean().optional(),
  unzips: z.boolean().optional(),
}) satisfies z.ZodType<JoinMessage>;

const number = z.number().min(-1e9).max(1e9);
const objectId = z.string().min(1).max(100);
const dragPreview = z.object({
  id: objectId,
  x: number, y: number, w: number, h: number,
  type: z.enum(OBJECT_TYPES),
  color: z.enum(COLORS),
}).partial().required({ id: true });
const presenceMessage = z.object({
  type: z.literal("presence"),
  cursor: z.object({ x: number, y: number }).nullable().optional(),
  selected: z.array(objectId).max(PRESENCE_LIMITS.selected).optional(),
  drag: z.array(dragPreview).max(PRESENCE_LIMITS.drag).optional(),
}) satisfies z.ZodType<PresenceMessage>;

export interface LiveOptions {
  /** How long a new connection may wait before it joins a board. */
  joinTimeoutMs?: number;
  /** How often to look for lost connections and for access that changed outside this server. */
  checkEveryMs?: number;
  /** How often to look for edits saved by another server, which only happens while a new version is deployed. */
  syncEveryMs?: number;
  /** After how many saved edits a board gets a new snapshot. */
  snapshotEvery?: number;
  /** While a board is edited, how long after the latest version to make the next. */
  versionEveryMs?: number;
  /** The same for when the last person leaves. */
  versionOnLeaveMs?: number;
}

export interface LiveDeps extends LiveOptions {
  db: PrismaClient;
  tokens: TokenService;
  log: Logger;
  webOrigins: string[];
}

/** Which people and boards a change of access is about. Whatever is left out means "all". */
export interface AccessChange {
  boardId?: string;
  userId?: string;
}
/** Call after the change is committed. Once it resolves, live connections obey the new rules. */
export type AccessChanged = (change: AccessChange) => Promise<void>;

/** Adds a browser's old copy to a shared board: all of it, or nothing if this fails. */
export type ImportBoard = (boardId: string, by: Requester, objects: CanvasObject[]) => Promise<ImportResult>;

/** Reads and edits boards for API requests, through the same rooms as live connections. */
export interface BoardAccess {
  /** Starts loading a board for someone who may see it and is about to join. Nobody waits for it. */
  prepare(boardId: string): void;
  /** Fails like an edit if `by` may not see the board when it is their turn. */
  read<T>(boardId: string, by: Requester, show: (doc: Y.Doc) => T): Promise<T>;
  /** Resolves once the edit is saved. See `ApiEdit` for what `make` has to be like. */
  edit<T>(boardId: string, by: Requester, make: (doc: Y.Doc) => T): Promise<T>;
  /** Saves the board as a version with this ID. Repeating it with the same ID does nothing. */
  saveVersion(boardId: string, by: Requester, id: string, name?: string): Promise<void>;
  /** Restores a version. Everything happens or nothing. Repeating it with the same ID does nothing. */
  restore(boardId: string, by: Requester, id: string, version: RestoreSource): Promise<RestoreAnswer>;
  /** Tells everyone who has the board open that there is a new comment. */
  commentsChanged(boardId: string): void;
}

/** The live connections of this server: who is connected to which board. */
export function createLive({ db, tokens, log, webOrigins, joinTimeoutMs = 10_000, checkEveryMs = 30_000, syncEveryMs = 5_000, snapshotEvery = 500, versionEveryMs = 10 * 60_000, versionOnLeaveMs = 2 * 60_000 }: LiveDeps) {
  const every = { snapshotEdits: snapshotEvery, versionMs: versionEveryMs, versionOnLeaveMs };
  const sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE });
  const rooms = new Map<string, Room>();
  let closing = false;

  function roomOf(boardId: string): Room {
    let room = rooms.get(boardId);
    if (!room) {
      const created: Room = new Room(boardId, db, log, every, (err) => {
        if (err) log.error({ err, boardId }, "Live board failed; everyone on it has to reconnect");
        if (rooms.get(boardId) === created) rooms.delete(boardId);
      });
      rooms.set(boardId, (room = created));
    }
    return room;
  }

  async function join(socket: WebSocket, message: string) {
    const parsed = joinMessage.safeParse(parseJson(message));
    if (!parsed.success) return socket.close(CLOSE.badMessage);
    const { token, boardId, vector, hearsRestores = false, hearsComments = false, hearsClosing = false, unzips = false } = parsed.data;
    // Edits have to wait for `joined`. Ignoring early ones would lose them without anyone noticing.
    const tooEarly = () => socket.close(CLOSE.badMessage);
    socket.on("message", tooEarly);
    const user = await tokens.authenticate(token);
    socket.off("message", tooEarly);
    if (closing) return socket.close(CLOSE.restarting);
    if (!user) return socket.close(CLOSE.signedOut);

    let unsaved = 0;
    const connection: Connection = {
      userId: user.id,
      name: user.name,
      color: user.color,
      tokenVersion: user.tokenVersion,
      expiresAt: expiryOf(token),
      hearsRestores,
      hearsComments,
      unzips,
      isOpen: () => socket.readyState === socket.OPEN,
      isBehind: () => socket.bufferedAmount > MAX_BEHIND,
      send(message) {
        if (socket.readyState !== socket.OPEN) return;
        if (socket.bufferedAmount > MAX_UNSENT) return socket.terminate();
        socket.send(message instanceof Uint8Array ? message : JSON.stringify(message));
      },
      close(code) {
        if (hearsClosing && socket.readyState === socket.OPEN) socket.send(JSON.stringify({ type: "closing", code } satisfies ServerMessage));
        socket.close(code);
      },
      handled(update) {
        unsaved -= update.length;
        if (unsaved <= MAX_UNSAVED) socket.resume();
      },
    };
    const room = roomOf(boardId);
    function hearPresence(message: Buffer) {
      const json = message.length <= PRESENCE_LIMITS.message ? parseJson(message.toString()) : undefined;
      if (!json || (json as { type?: unknown }).type !== "presence") return socket.close(CLOSE.badMessage);
      const parsed = presenceMessage.safeParse(json);
      if (!parsed.success) return; // Not worth a disconnection, which could cost the user unsaved edits.
      const { type: _type, ...change } = parsed.data;
      room.showPresence(connection, change);
    }
    socket.on("close", () => room.leave(connection));
    socket.on("message", (data, isBinary) => {
      // Not confirmed, so the browser sends it again after reconnecting.
      if (closing || socket.readyState !== socket.OPEN) return;
      if (!isBinary) return hearPresence(toBytes(data));
      const update = toBytes(data);
      unsaved += update.length;
      if (unsaved > MAX_UNSAVED) socket.pause();
      room.receive(connection, update);
    });
    await room.join(connection, fromBase64(vector));
  }

  const answered = new WeakSet<WebSocket>();
  sockets.on("connection", (socket) => {
    answered.add(socket);
    socket.on("pong", () => answered.add(socket));
    // Needed even though there is nothing to do: "close" always follows.
    socket.on("error", (err) => log.debug({ err }, "Live connection error"));
    const timer = setTimeout(() => socket.close(CLOSE.signedOut), joinTimeoutMs);
    socket.once("close", () => clearTimeout(timer));
    socket.once("message", (data, isBinary) => {
      clearTimeout(timer);
      if (isBinary) return socket.close(CLOSE.badMessage);
      join(socket, toBytes(data).toString()).catch((err: unknown) => {
        log.error({ err }, "Could not join a live board");
        socket.close(CLOSE.tryAgain);
      });
    });
  });

  const checks = setInterval(() => {
    for (const socket of sockets.clients) {
      if (!answered.delete(socket)) socket.terminate();
      else socket.ping();
    }
    void accessChanged({});
  }, checkEveryMs);
  checks.unref();
  const syncs = setInterval(() => {
    for (const room of rooms.values()) void room.sync();
  }, syncEveryMs);
  syncs.unref();

  const accessChanged: AccessChanged = async ({ boardId, userId }) => {
    const affected = boardId === undefined ? [...rooms.values()] : [rooms.get(boardId)];
    await Promise.all(affected.map((room) => room?.recheck(userId)));
  };

  // Through the room, so that it can't run at the same time as an edit or another import.
  const importBoard: ImportBoard = async (boardId, by, objects) => {
    if (closing) throw new HttpError(503, "The server is restarting. Please try again.");
    return roomOf(boardId).import(by, objects);
  };

  /**
   * Tries once more if the database failed, in a fresh room that loads what was really saved. Safe
   * for edits because they are written so that a second run finds what the first one did.
   */
  async function useRoom<T>(boardId: string, use: (room: Room) => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      if (closing) throw new HttpError(503, "The server is restarting. Please try again.");
      try {
        return await use(roomOf(boardId));
      } catch (error) {
        if (!(error instanceof RoomFailed)) throw error;
        if (attempt === 2) throw new HttpError(503, "The server couldn't reach the database. Please try again.");
      }
    }
  }
  const boards: BoardAccess = {
    prepare(boardId) {
      if (!closing) roomOf(boardId).prepare();
    },
    read: (boardId, by, show) => useRoom(boardId, (room) => room.read(by, show)),
    edit: (boardId, by, make) => useRoom(boardId, (room) => room.edit(by, make)),
    saveVersion: (boardId, by, id, name) => useRoom(boardId, (room) => room.saveVersion(by, id, name)),
    commentsChanged: (boardId) => rooms.get(boardId)?.commentsChanged(),
    // Only one try. A second one would keep everyone waiting again, most likely for nothing.
    async restore(boardId, by, id, version) {
      if (closing) throw new HttpError(503, "The server is restarting. Nothing was restored. Please try again.");
      try {
        return await roomOf(boardId).restore(by, id, version);
      } catch (error) {
        if (!(error instanceof RoomFailed)) throw error;
        throw new HttpError(503, "The server couldn't confirm that the version was restored. Please look at the board, and try again if it wasn't.");
      }
    },
  };

  function upgrade(req: IncomingMessage, stream: Duplex, head: Buffer) {
    const refuse = (status: string) => stream.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    stream.on("error", () => stream.destroy());
    if (closing) return refuse("503 Service Unavailable");
    if (req.url?.split("?")[0] !== LIVE_PATH) return refuse("404 Not Found");
    // Browsers always send an origin and pages can't fake it. Other programs need a token anyway.
    const { origin } = req.headers;
    if (origin !== undefined && !webOrigins.includes(origin)) return refuse("403 Forbidden");
    sockets.handleUpgrade(req, stream, head, (socket) => sockets.emit("connection", socket, req));
  }

  const dropAll = () => {
    for (const socket of sockets.clients) socket.terminate();
  };

  return {
    accessChanged,
    importBoard,
    boards,
    attach: (server: Server) =>
      void server.on("upgrade", (req, stream, head) => {
        // Not listening any more means that the server is about to stop.
        if (server.listening) upgrade(req, stream, head);
        else stream.destroy();
      }),
    /** Saves every update that has arrived and disconnects everyone. */
    async close() {
      closing = true;
      clearInterval(checks);
      clearInterval(syncs);
      await Promise.all([...rooms.values()].map((room) => room.close(CLOSE.restarting)));
      for (const socket of sockets.clients) socket.close(CLOSE.restarting);
      // Give browsers a moment to answer, but don't let a dead one hold up the shutdown.
      const deadline = Date.now() + 1000;
      while (sockets.clients.size > 0 && Date.now() < deadline) await new Promise((done) => setTimeout(done, 20));
      dropAll();
    },
    /** Disconnects everyone at once, when `close` takes too long. Browsers send again what wasn't confirmed. */
    dropAll,
  };
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function toBytes(data: RawData): Buffer {
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.isBuffer(data) ? data : Buffer.from(data);
}
