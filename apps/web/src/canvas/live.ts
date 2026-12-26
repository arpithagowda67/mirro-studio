import * as Y from "yjs";
import { createStore } from "zustand/vanilla";
import {
  CLOSE, createHistory, fromBase64, onObjectsChanged, readObject, readObjects, toBase64,
  type JoinMessage, type Person, type PresenceMessage, type Restored, type Role, type ServerMessage,
} from "@mirro/board";
import { canEdit } from "../lib/roles.ts";
import { updatePeople } from "./presence.ts";
import { openUnsent, type Unsent } from "./unsent.ts";
import { findLost, openRecovery, withOthersEdits } from "./recovery.ts";
import type { SharedBoard } from "./store.ts";
import type { CanvasObject, Objects } from "./types.ts";

/** Close codes that mean the server won't take our edits. 1009 is the standard one for a message too big. */
const REFUSED = new Set<number>([CLOSE.badMessage, CLOSE.conflict, CLOSE.forged, CLOSE.invalid, 1009]);
/** Edits made within this time are sent together. */
const BATCH_MS = 40;
const RETRY_MS = { first: 500, longest: 10_000 };
/** A connection that hasn't answered for this long is given up. */
const SILENCE_MS = 15_000;

/** Edits the server would not take, and that were dropped here. */
export interface Refusal {
  reason: "readOnly" | "invalid";
  /** How many objects had changes that were not saved. */
  count: number;
  /** The text in those objects, so the user can keep it. */
  text: string;
}

export interface LiveState {
  /** The board has arrived. Until then nothing can be shown. */
  loaded: boolean;
  connected: boolean;
  role: Role | null;
  /** The user may edit now. False while a refused document is being replaced. */
  editable: boolean;
  /** Some edits are not confirmed by the server yet. */
  unsaved: boolean;
  /** They are stored in this browser too, so closing the tab doesn't lose them. */
  kept: boolean;
  refusal: Refusal | null;
  /** The board was restored to an earlier version while this was open. */
  restored: Restored | null;
  /** Goes up whenever the server says that there is a new comment. */
  commentNews: number;
  /** Set when reconnecting makes no sense. */
  ended: "signedOut" | "noAccess" | "broken" | null;
}

export interface LiveBoardOptions {
  userId: string;
  boardId: string;
  url: string;
  /** The token to join with, or null if this user is no longer signed in here. */
  getToken(): string | null;
  retryMs?: typeof RETRY_MS;
  silenceMs?: number;
}

/**
 * One board, shared live through the server. Edits go into a local Yjs document at once and are sent
 * from there, so losing the connection only delays them. Whatever the server hasn't confirmed is
 * sent again after reconnecting; sending something twice does no harm.
 *
 * The document is kept in memory only, but unconfirmed edits are also stored in the browser. If the tab
 * is closed, the next one that opens the board on this computer sends them (see unsent.ts).
 */
export function createLiveBoard({ userId, boardId, url, getToken, retryMs = RETRY_MS, silenceMs = SILENCE_MS }: LiveBoardOptions) {
  const state = createStore<LiveState>(() => ({
    loaded: false, connected: false, role: null, editable: false, unsaved: false, kept: false, refusal: null, restored: null, commentNews: 0, ended: null,
  }));
  /** The others on the board. Nobody while disconnected, because then nothing is known about them. */
  const people = createStore<readonly Person[]>(() => []);
  /** What restores have replaced before it was saved. */
  const recovery = openRecovery(userId, boardId);
  /** Unconfirmed edits, for the next tab if this one is closed. */
  const unsent = openUnsent(userId, boardId, () => ({
    restore: knownRestore ?? null,
    before: pick(settled, unsavedIds),
    mine: pick(objects, unsavedIds),
    ids: [...unsavedIds],
  }), (kept) => state.setState({ kept }));
  const listeners = new Set<(objects: Objects) => void>();
  let objects: Objects = {};
  let { doc, history } = openDocument();
  /** Set while a refused document is being replaced: what the user had, and which objects had unsaved edits. */
  let discarded: { reason: Refusal["reason"]; objects: Objects; ids: Set<string> } | null = null;
  let unsavedIds = new Set<string>();
  /** The board without the unsaved edits, as far as this is known. */
  let settled: Objects = {};
  /** The latest restore this tab knows of. Undefined before joining for the first time. */
  let knownRestore: string | null | undefined;
  /** Set between hearing of a restore and seeing it. */
  let expected: Restored | null = null;
  /** The latest restore of the board, as the server told when joining. */
  let latestRestore: Restored | null = null;

  let socket: WebSocket | null = null;
  /** The server has let this connection in, so edits can be sent. */
  let joined = false;
  /** Updates that wait for the next batch, and how many this connection has sent and had confirmed. */
  let batch: Uint8Array[] = [];
  let sent = 0;
  let saved = 0;
  let batchTimer: ReturnType<typeof setTimeout> | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let silenceTimer: ReturnType<typeof setTimeout> | undefined;
  let failures = 0;
  /** Refusals and rejected sign-ins since the last time everything was in order. */
  let rejections = 0;
  let closed = false;

  function openDocument() {
    const doc = new Y.Doc();
    const history = createHistory(doc);
    onObjectsChanged(doc, (ids) => {
      // A new copy is shown once it is complete, and `arrive` reads it then.
      if (discarded || !state.getState().loaded) return;
      const next: Record<string, CanvasObject> = { ...objects };
      for (const id of ids) {
        const object = readObject(doc, id);
        if (object) next[id] = object;
        else delete next[id];
      }
      show(next);
    });
    doc.on("update", noteEdit);
    return { doc, history };
  }

  /** Puts this user's own edits in line to be sent. */
  function noteEdit(update: Uint8Array, origin: unknown, _doc: Y.Doc, change: Y.Transaction) {
    if (origin === "server") return;
    batch.push(update);
    unsent.add(update);
    for (const [type] of change.changedParentTypes) {
      // The path of an object's fields and text starts with the object's ID.
      const id = pathStart(type);
      if (id) unsavedIds.add(id);
    }
    state.setState({ unsaved: true });
    batchTimer ??= setTimeout(sendBatch, BATCH_MS);
  }

  /** The key under which a type sits in the root map that holds it. */
  function pathStart(type: Y.AbstractType<any>): string | null {
    let item = type._item;
    while (item?.parent instanceof Y.AbstractType && item.parent._item) item = item.parent._item;
    return item?.parentSub ?? null;
  }

  function show(next: Objects) {
    objects = next;
    for (const listener of [...listeners]) listener(objects);
  }

  function send(update: Uint8Array) {
    sent++;
    socket!.send(update as Uint8Array<ArrayBuffer>);
    silenceTimer ??= setTimeout(lose, silenceMs);
  }

  function sendBatch() {
    clearTimeout(batchTimer);
    batchTimer = undefined;
    // While disconnected they stay in the document, and are sent from there after reconnecting.
    if (batch.length > 0 && joined) send(Y.mergeUpdates(batch));
    batch = [];
  }

  function connect() {
    clearTimeout(retryTimer);
    if (closed || socket || state.getState().ended) return;
    const token = getToken();
    if (!token) return end("signedOut");
    const current = new WebSocket(url);
    current.binaryType = "arraybuffer";
    socket = current;
    silenceTimer = setTimeout(lose, silenceMs);
    current.onopen = () => {
      const join: JoinMessage = {
        type: "join", token, boardId, vector: toBase64(Y.encodeStateVector(doc)), hearsRestores: true, hearsComments: true, hearsClosing: true,
        unzips: typeof DecompressionStream === "function",
      };
      current.send(JSON.stringify(join));
    };
    /** The next binary message is compressed. */
    let zipped = false;
    /** What arrives while that is being unpacked. It has to wait its turn. */
    let waiting: (string | ArrayBuffer)[] | null = null;
    const take = (data: string | ArrayBuffer) => {
      if (typeof data !== "string") return receive(new Uint8Array(data));
      const message = JSON.parse(data) as ServerMessage;
      if (message.type === "joined") zipped = message.zipped === true;
      hear(message);
    };
    current.onmessage = ({ data }: MessageEvent<string | ArrayBuffer>) => {
      if (waiting) return void waiting.push(data);
      if (!zipped || typeof data === "string") return take(data);
      zipped = false;
      const late = (waiting = []) as (string | ArrayBuffer)[];
      unzip(data).then(
        (board) => {
          waiting = null;
          // Each of them may end the connection, and nothing that came through it counts after that.
          for (const next of [board, ...late]) if (socket === current) take(next);
        },
        () => {
          if (socket === current) lose();
        },
      );
    };
    current.onclose = ({ code }) => {
      if (socket === current) leave(code);
    };
  }

  function receive(update: Uint8Array) {
    const [mine, ids] = [objects, new Set(unsavedIds)];
    // While anything listens for updates, Yjs encodes this one again. For a whole board that takes long,
    // and before the first one is shown there can't be any edits to listen for.
    const first = !state.getState().loaded;
    if (first) doc.off("update", noteEdit);
    Y.applyUpdate(doc, update, "server");
    if (first) doc.on("update", noteEdit);
    if (!state.getState().connected) arrive();
    if (expected) compareRestored(expected, mine, ids);
    // So that what others change meanwhile doesn't count as this user's.
    else if (state.getState().unsaved) settled = withOthersEdits(settled, mine, objects);
    if (!state.getState().unsaved) settled = objects;
  }

  function hear(message: ServerMessage) {
    if (message.type === "saved") {
      saved = message.count;
      clearTimeout(silenceTimer);
      silenceTimer = saved < sent ? setTimeout(lose, silenceMs) : undefined;
      if (saved === sent && batch.length === 0) allSaved();
      return;
    }
    if (message.type === "people") {
      return people.setState(updatePeople(people.getState(), message.all, message.here, message.left), true);
    }
    if (message.type === "restored") return hearRestore(message);
    if (message.type === "comments") return state.setState((s) => ({ commentNews: s.commentNews + 1 }));
    if (message.type === "closing") return leave(message.code);
    const { role } = message;
    if (message.type === "role") return setRole(role);
    latestRestore = message.restored ?? null;
    if (message.restored !== undefined) hearRestore(message.restored);
    // Joined. What we are missing comes next; send what the server is missing.
    joined = true;
    sent = saved = 0;
    batch = [];
    clearTimeout(silenceTimer);
    silenceTimer = undefined;
    if (state.getState().unsaved) {
      // Lost the right to edit while away. The server would refuse, so don't even ask.
      if (!canEdit(role)) return discard("readOnly");
      send(Y.encodeStateAsUpdate(doc, fromBase64(message.vector)));
    }
    state.setState({ role });
  }

  /** The board was restored, and what comes next shows it. */
  function hearRestore(restored: Restored | null) {
    const isNews = knownRestore !== undefined && restored !== null && restored.id !== knownRestore;
    knownRestore = restored?.id ?? null;
    if (!isNews) return;
    history.clear();
    expected = restored;
    const { id, by, to } = restored;
    state.setState({ restored: { id, by, to } });
  }

  /**
   * Edits that met the restore on their way are merged with it, and for a field that both changed only
   * one of the two values can stay. If it isn't this user's, theirs goes into a report that stays until
   * they put it away.
   */
  function compareRestored(restored: Restored, mine: Objects, ids: Set<string>) {
    expected = null;
    const lost = findLost(ids, settled, mine, objects);
    if (lost.length > 0) recovery.add(restored, lost);
  }

  /** The document now has everything the server had when we joined. */
  function arrive() {
    failures = 0;
    const previous = discarded;
    discarded = null;
    const now = readObjects(doc);
    const { role } = state.getState();
    if (previous) state.setState({ refusal: describe(previous, now) });
    const isFirst = !state.getState().loaded;
    state.setState({ loaded: true, connected: true, editable: canEdit(role!) });
    if (!state.getState().unsaved) rejections = 0;
    show(now);
    if (isFirst) {
      settled = now;
      for (const left of unsent.fromOtherTabs()) sendLeftover(left, canEdit(role!));
    }
  }

  /**
   * Edits that another tab couldn't send before it was closed. They may already be on the server, or still
   * be sent by that tab too. Applying them twice changes nothing.
   */
  function sendLeftover(left: Unsent, mayEdit: boolean) {
    if (!mayEdit) {
      const refusal = describe({ reason: "readOnly", objects: left.mine, ids: new Set(left.ids) }, objects);
      if (refusal.count > 0) state.setState({ refusal });
      return left.forget();
    }
    const restored = latestRestore && latestRestore.id !== left.restore ? latestRestore : null;
    try {
      Y.applyUpdate(doc, left.update, "left over");
    } catch {
      return left.forget(); // Damaged, so nothing can be done with it.
    }
    if (restored) {
      const lost = findLost(left.ids, left.before, left.mine, objects);
      if (lost.length > 0) recovery.add(restored, lost);
    }
    // They are stored as this tab's own now.
    if (unsent.store()) left.forget();
  }

  function allSaved() {
    rejections = 0;
    unsavedIds = new Set();
    settled = objects;
    unsent.clear();
    state.setState({ unsaved: false });
  }

  const setRole = (role: Role) => state.setState({ role, editable: canEdit(role) && !discarded });

  function leave(code: number) {
    disconnect();
    if (code === CLOSE.noAccess) return end("noAccess");
    if (code === CLOSE.signedOut) {
      // Joining too slowly gives the same code, so try once more before believing it.
      if (++rejections > 1) return end("signedOut");
    } else if (code === CLOSE.readOnly) return discard("readOnly");
    else if (REFUSED.has(code)) return discard("invalid");
    retry();
  }

  /** Treats the connection as gone without waiting for the browser to notice. */
  function lose() {
    if (!socket) return;
    disconnect();
    retry();
  }

  function disconnect() {
    const old = socket;
    socket = null;
    joined = false;
    clearTimeout(silenceTimer);
    silenceTimer = undefined;
    state.setState({ connected: false });
    if (people.getState().length > 0) people.setState([], true);
    old?.close();
  }

  function retry() {
    clearTimeout(retryTimer);
    const wait = Math.min(retryMs.longest, retryMs.first * 2 ** failures++);
    // Not all at the same moment after a server restart.
    retryTimer = setTimeout(connect, wait * (0.5 + Math.random() / 2));
  }

  /**
   * The server refused our edits. They can't be taken out of a Yjs document, so drop the whole
   * document and load the server's. Then nothing is left that could be sent, and refused, again.
   */
  function discard(reason: Refusal["reason"]) {
    disconnect();
    clearTimeout(batchTimer);
    batchTimer = undefined;
    batch = [];
    discarded ??= { reason, objects, ids: unsavedIds };
    expected = null;
    unsavedIds = new Set();
    unsent.clear();
    history.destroy();
    doc.destroy();
    ({ doc, history } = openDocument());
    state.setState({ unsaved: false, editable: false });
    if (++rejections > 3) return end("broken");
    retry();
  }

  function end(ended: NonNullable<LiveState["ended"]>) {
    disconnect();
    clearTimeout(retryTimer);
    state.setState({ ended, editable: false });
  }

  function online() {
    failures = 0;
    connect();
  }

  if (typeof window !== "undefined") {
    window.addEventListener("online", online);
    window.addEventListener("offline", lose);
    window.addEventListener("pagehide", sendBatch);
    window.addEventListener("pagehide", unsent.store);
  }
  connect();

  const shared: SharedBoard = {
    objects: () => objects,
    edit: (changes, options) => history.edit(changes, options),
    cancel: () => history.cancel(),
    undo: () => history.undo(),
    redo: () => history.redo(),
    canUndo: () => history.canUndo(),
    canRedo: () => history.canRedo(),
    latestStep: () => history.latestStep(),
  };

  return {
    state,
    people,
    recovery,
    shared,
    /** Not part of the document and not confirmed. If it gets lost, the next one makes up for it. */
    sendPresence(message: PresenceMessage) {
      if (joined) socket!.send(JSON.stringify(message));
    },
    /** Calls `listener` whenever the board's objects change, until the returned function is called. */
    onObjects(listener: (objects: Objects) => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** The document as it is now. It is replaced when the server refuses an edit. */
    document: () => doc,
    dismissRestored: () => state.setState({ restored: null }),
    dismissRefusal: () => state.setState({ refusal: null }),
    /** The text of everything that isn't saved, for when it can't be saved any more. */
    unsavedText: () => textOf(objects, unsavedIds),
    /** Sends what is waiting and disconnects for good. */
    close() {
      sendBatch();
      closed = true;
      unsent.close();
      disconnect();
      clearTimeout(retryTimer);
      recovery.close();
      if (typeof window !== "undefined") {
        window.removeEventListener("online", online);
        window.removeEventListener("offline", lose);
        window.removeEventListener("pagehide", sendBatch);
        window.removeEventListener("pagehide", unsent.store);
      }
    },
  };
}

export type LiveBoard = ReturnType<typeof createLiveBoard>;

const pick = (objects: Objects, ids: Set<string>): Objects =>
  Object.fromEntries([...ids].flatMap((id) => (objects[id] ? [[id, objects[id]]] : [])));

const unzip = (data: ArrayBuffer): Promise<ArrayBuffer> =>
  new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();

const textOf = (objects: Objects, ids: Iterable<string>) =>
  [...ids].flatMap((id) => objects[id]?.text.trim() || []).join("\n\n");

function describe({ reason, objects, ids }: { reason: Refusal["reason"]; objects: Objects; ids: Set<string> }, now: Objects): Refusal {
  // Leave out objects that look the same on the server, whose edits did get through.
  const lost = [...ids].filter((id) => JSON.stringify(sorted(objects[id])) !== JSON.stringify(sorted(now[id])));
  return { reason, count: lost.length, text: textOf(objects, lost) };
}
const sorted = (object?: CanvasObject) => object && Object.entries(object).sort(([a], [b]) => (a < b ? -1 : 1));
