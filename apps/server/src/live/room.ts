import { randomInt, randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { gzip } from "node:zlib";
import * as Y from "yjs";
import type { Logger } from "pino";
import {
  CLOSE, countTogether, hasOnlyKnownParts, importObjects, isAcceptable, readObjects, RESTORE_LIMIT, restoreInSteps, reviewChanges, toBase64, tooLargeToRestore,
  type CanvasObject, type CloseCode, type Presence, type RestoreResult, type Review, type ServerMessage,
} from "@mirro/board";
import type { Prisma, PrismaClient, Role, VersionKind } from "@mirro/db";
import { hasRole, liveDenial, loadBoardAccess, lockBoardAccess, type LiveAccess, type LiveUser } from "../access.ts";
import { HttpError } from "../errors.ts";
import { PresenceBoard, type Participant } from "./presence.ts";
import {
  isIncomplete, loadBoard, loadLater, lockSaving, removeCovered, saveSnapshot, UnknownEdits, type Stored,
} from "./storage.ts";
import { addVersion, KEEP, latestRestore, loadHistory, momentInSteps, momentOf, pause, type History } from "./versions.ts";

/** One browser tab that is connected to a board. */
export interface Connection extends LiveUser, Participant {
  /** Whether it can be told about a restore. Tabs opened before that existed can't. */
  readonly hearsRestores: boolean;
  /** The same for new comments. */
  readonly hearsComments: boolean;
  /** Whether it can take the board compressed when it joins. */
  readonly unzips: boolean;
  send(message: ServerMessage | Uint8Array): void;
  close(code: CloseCode): void;
  isOpen(): boolean;
  /** Called when an update has been dealt with, whatever the outcome. */
  handled(update: Uint8Array): void;
}

/** Who asks for something through the API. Their sign-in was checked by the route. */
export type Requester = Pick<LiveUser, "userId" | "tokenVersion"> & Partial<Pick<LiveUser, "expiresAt">>;

export interface ImportResult {
  /** How many objects are new on the board. */
  added: number;
  /** How many the board already knew, from an earlier import. They were left as they are, even if deleted. */
  known: number;
}

/** The version to restore. */
export interface RestoreSource {
  objects: CanvasObject[];
  createdAt: Date;
}
export interface RestoreAnswer extends RestoreResult {
  /** The version with the board as it was before, or null if the board already looked like that. */
  beforeId: string | null;
}

/** How often to store the board as a whole. */
export interface Rhythm {
  /** After how many saved edits to make a new snapshot. */
  snapshotEdits: number;
  /** While people edit, how long after the latest version to make the next, and the same for when the last one leaves. */
  versionMs: number;
  versionOnLeaveMs: number;
}

/** An update from a browser. */
interface Incoming {
  from: Connection;
  update: Uint8Array;
}

/** An edit asked for through the API. */
interface ApiEdit {
  by: Requester;
  /**
   * Makes the edit and returns the answer. It may run again after a failure, and the document may
   * then already have the edit, so a second run must do no harm. To refuse, it throws an HttpError
   * before changing anything.
   */
  make(doc: Y.Doc): unknown;
  resolve(answer: unknown): void;
  reject(error: unknown): void;
}

type Edit = Incoming | ApiEdit;
const isApiEdit = (edit: Edit): edit is ApiEdit => "make" in edit;
const userOf = (edit: Edit) => (isApiEdit(edit) ? edit.by.userId : edit.from.userId);

/** The board could not be loaded or saved. It is unclear whether an edit was saved. */
export class RoomFailed extends Error {}

/** The document as the database has it. */
interface Loaded extends Stored {
  /** Reviews what the last update changed. */
  review: () => Review;
  /** Which user each session belongs to: the first one to write with it. */
  owners: Map<string, string>;
  history: History;
}

type LoadDb = Pick<PrismaClient, "board" | "boardUpdate" | "boardSnapshot" | "boardSession" | "boardVersion">;

/** What is known about a connection once it is in the room. */
interface Member {
  role: Role;
  saved: number;
  /** When something last arrived from an old tab that is about to be closed. See `#retire`. */
  retiring?: number;
}

/** In milliseconds: how long to wait for a database connection, and how long saving may take. */
const TRANSACTION = { maxWait: 5_000, timeout: 10_000 };
/** How long a board stays loaded after an API request, so that the next one doesn't have to load it again. */
const KEEP_MS = 30_000;
/** In bytes: from which size a board is sent compressed to someone who joins. */
const ZIP_FROM = 16 * 1024;
const zip = promisify(gzip);
/** How long an old tab has to be quiet before it is closed after a restore, and when to stop waiting for that. */
const RETIRE_MS = { quiet: 700, longest: 3_000 };
/** How long to wait before trying again after a snapshot or a version failed. */
const SNAPSHOT_RETRY_MS = 30_000;

class RejectedUpdate extends Error {
  constructor(
    readonly edit: Edit,
    readonly code: CloseCode,
  ) {
    super("Update rejected");
  }
}

/**
 * One open board on the server: its document and everyone connected to it.
 *
 * Tasks run strictly one after another. An update is checked and saved first, and only then sent to
 * the others and confirmed to its author. So between tasks the document holds exactly what is in the
 * database, and nobody ever sees an edit that may still be refused or lost.
 *
 * While a new version is deployed, the old server keeps running for a minute or two, and both may have
 * the same board open. They take turns saving, and each takes in what the other has saved before it
 * checks an edit. In between, `sync` does the same for people who only watch.
 */
export class Room {
  #board: Loaded | null = null;
  readonly #present = new Map<Connection, Member>();
  readonly #presence = new PresenceBoard<Connection>();
  /** Connections that sent something unacceptable. The rest of what they sent is ignored. */
  readonly #rejected = new WeakSet<Connection>();
  #waiting: Edit[] = [];
  /** The session under which each person's API edits are recorded. Never the same as one of their tabs. */
  readonly #apiSessions = new Map<string, number>();
  #keepUntil = 0;
  #keepTimer: ReturnType<typeof setTimeout> | undefined;
  #lastTask: Promise<void> = Promise.resolve();
  #tasks = 0;
  #failed = false;
  /** The document has to be loaded again, because it isn't certain to match the database. */
  #outdated = false;
  #nextSnapshot = 0;
  /** The snapshot that is being made, if any. */
  #snapshot: Promise<void> | null = null;
  #nextVersion = 0;
  /** The automatic version that is being saved, if any. */
  #version: Promise<void> | null = null;
  #closing = false;

  constructor(
    private readonly boardId: string,
    private readonly db: PrismaClient,
    private readonly log: Logger,
    private readonly every: Rhythm,
    /** Called when nobody is here and nothing is left to do, or when the room can't go on. */
    private readonly onDone: (error?: unknown) => void,
  ) {}

  /** Lets someone in who may read the board, and sends them what they are missing. */
  join(connection: Connection, vector: Uint8Array): Promise<void> {
    return this.#run(async () => {
      const access = (await loadBoardAccess(this.db, this.boardId, [connection.userId])).get(connection.userId);
      const denial = liveDenial(connection, access, "VIEWER");
      if (denial) return connection.close(denial);
      const { doc, history } = await this.#current();
      let missing: Uint8Array;
      try {
        missing = Y.encodeStateAsUpdate(doc, vector);
      } catch {
        return connection.close(CLOSE.badMessage);
      }
      // Edits by others wait for this task to end, so none can overtake it.
      const zipped = connection.unzips && missing.length > ZIP_FROM;
      if (zipped) missing = await zip(missing, { level: 1 });
      // It may have disconnected while this was loading, and then nobody would remove it again.
      if (!connection.isOpen()) return;
      const { role } = access!;
      this.#present.set(connection, { role, saved: 0 });
      connection.send({ type: "joined", role, vector: toBase64(Y.encodeStateVector(doc)), restored: history.restored, ...(zipped && { zipped }) });
      // An old tab that had the board open before can't tell whether that was before the restore.
      if (history.restored && Y.decodeStateVector(vector).size > 0) this.#retire(connection);
      connection.send(missing);
      this.#presence.enter(connection);
    }, connection);
  }

  /**
   * Loads the board ahead of someone who is about to join. It shows nothing to anyone: joining still
   * checks their access, and takes in what was saved since. If it fails, joining tries again.
   */
  prepare(): void {
    this.#keep();
    if (this.#board || this.#tasks > 0) return;
    void this.#run(async () => {
      try {
        await this.#current();
      } catch (err) {
        this.log.warn({ err, boardId: this.boardId }, "Could not load a board in advance");
      }
    });
  }

  /** Someone disconnected. Updates that already arrived from them are still saved. */
  leave(connection: Connection): void {
    this.#forget(connection);
    this.#checkDone();
  }

  /** Takes in an update. Those that arrive while others are being saved are saved together. */
  receive(from: Connection, update: Uint8Array): void {
    const member = this.#present.get(from);
    if (member?.retiring) member.retiring = Date.now();
    this.#enqueue({ from, update });
  }

  /**
   * Makes an edit for someone who isn't connected. It waits in the same queue as the updates from
   * browsers and goes through the same checks. Resolves once it is saved and on its way to everyone here.
   */
  edit<T>(by: Requester, make: (doc: Y.Doc) => T): Promise<T> {
    this.#keep();
    return new Promise<T>((resolve, reject) => {
      if (this.#failed) return reject(new RoomFailed());
      this.#enqueue({ by, make, resolve: resolve as (answer: unknown) => void, reject });
    });
  }

  /** Reads the board as it is in the database, if the reader may still see it once it is their turn. */
  async read<T>(by: Requester, show: (doc: Y.Doc) => T): Promise<T> {
    this.#keep();
    let answer: { value: T } | undefined;
    let refusal: HttpError | null = null;
    await this.#run(async () => {
      const { doc } = await this.#current();
      // Last, so that nothing slow comes between this check and reading.
      const access = await loadBoardAccess(this.db, this.boardId, [by.userId]);
      refusal = refusalFor(by, access.get(by.userId), "VIEWER");
      if (!refusal) answer = { value: show(doc) };
    });
    if (refusal) throw refusal;
    if (!answer) throw new RoomFailed();
    return answer.value;
  }

  #enqueue(edit: Edit) {
    this.#waiting.push(edit);
    if (this.#waiting.length === 1) void this.#run(() => this.#saveWaiting());
  }

  #keep() {
    this.#keepUntil = Date.now() + KEEP_MS;
  }

  /**
   * Adds a browser's old copy. Resolves only after it is saved. Repeating it is harmless, which also
   * helps when a failure leaves it unclear whether it was saved.
   */
  async import(by: Requester, objects: CanvasObject[]): Promise<ImportResult> {
    let result: ImportResult | undefined;
    let refusal: HttpError | undefined;
    await this.#run(async () => {
      try {
        result = await this.#import(by, objects);
      } catch (error) {
        // A refusal is certain to have saved nothing, so everyone else can carry on.
        if (!(error instanceof HttpError)) throw error;
        refusal = error;
      }
    });
    if (refusal) throw refusal;
    if (!result) throw new HttpError(503, "The server couldn't confirm the import. Please try again.");
    return result;
  }

  /** Saves the board as it is now, in turn with the edits. */
  saveVersion(by: Requester, id: string, name?: string): Promise<void> {
    return this.#ask(async () => {
      const row = await this.db.$transaction(async (tx) => {
        await lockSaving(tx, this.boardId);
        const board = await this.#current(tx);
        const access = (await lockBoardAccess(tx, this.boardId, [by.userId])).get(by.userId);
        const refusal = refusalFor(by, access, "EDITOR");
        if (refusal) throw refusal;
        if (await this.#hasVersion(tx, id, "MANUAL")) return null;
        if ((await tx.boardVersion.count({ where: { boardId: this.boardId, kind: "MANUAL" } })) >= KEEP.MANUAL) {
          throw new HttpError(409, `A board can keep ${KEEP.MANUAL} saved versions. The owner has to delete one first.`);
        }
        return addVersion(tx, this.boardId, momentOf(board), board.owners, { id, kind: "MANUAL", name, createdById: by.userId });
      }, TRANSACTION);
      if (row) this.#noteVersion(row);
    });
  }

  /**
   * Makes the board look like an earlier version, as one new edit. In one transaction, the board as it
   * was is saved as a version too, so either both are there or nothing has happened. Edits that are
   * still on their way are saved after it and merged like any others.
   */
  restore(by: Requester, id: string, version: RestoreSource): Promise<RestoreAnswer> {
    return this.#ask(() => this.#restore(by, id, version));
  }

  /** Shows the others where someone points and what they do. Only people who may edit can drag objects. */
  showPresence(from: Connection, { drag, ...change }: Partial<Presence>): void {
    const member = this.#present.get(from);
    if (!member) return;
    this.#presence.update(from, drag && hasRole(member.role, "EDITOR") ? { ...change, drag } : change);
  }

  /** Says only that there is something new. Browsers get it through the API, which checks what they may see. */
  commentsChanged(): void {
    for (const connection of this.#present.keys()) {
      if (connection.hearsComments) connection.send({ type: "comments" });
    }
  }

  /** Shows people here what another server has saved. */
  async sync(): Promise<void> {
    // Anything else that is waiting does the same.
    if (this.#tasks > 0 || this.#present.size === 0) return;
    await this.#run(async () => {
      try {
        await this.#current();
      } catch (err) {
        // Nobody loses anything by seeing it later.
        this.log.warn({ err, boardId: this.boardId }, "Could not look for edits of another server");
      }
    });
  }

  /** Checks again what people here may do: everyone, or just one user. */
  recheck(userId?: string): Promise<void> {
    return this.#run(async () => {
      const connections = [...this.#present.keys()].filter((c) => userId === undefined || c.userId === userId);
      if (connections.length === 0) return;
      const access = await loadBoardAccess(this.db, this.boardId, [...new Set(connections.map((c) => c.userId))]);
      for (const connection of connections) {
        const now = access.get(connection.userId);
        const denial = liveDenial(connection, now, "VIEWER");
        const member = this.#present.get(connection);
        if (denial) this.#remove(connection, denial);
        else if (member && !member.retiring && member.role !== now!.role) {
          member.role = now!.role;
          connection.send({ type: "role", role: member.role });
          if (!hasRole(member.role, "EDITOR")) this.#presence.update(connection, { drag: [] });
        }
      }
    });
  }

  /** Saves everything that has arrived, disconnects everyone, and finishes a snapshot under way. */
  async close(code: CloseCode): Promise<void> {
    await this.#run(async () => {
      for (const connection of [...this.#present.keys()]) this.#remove(connection, code);
      this.#keepUntil = 0;
      this.#closing = true;
    });
    await Promise.all([this.#snapshot, this.#version]);
  }

  /** Does something in turn that someone asked for. Unlike other failures, a refusal is only their problem. */
  async #ask<T>(task: () => Promise<T>): Promise<T> {
    this.#keep();
    let answer: { value: T } | undefined;
    let refusal: HttpError | undefined;
    await this.#run(async () => {
      try {
        answer = { value: await task() };
      } catch (error) {
        if (!(error instanceof HttpError)) throw error;
        refusal = error;
      }
    });
    if (refusal) throw refusal;
    if (!answer) throw new RoomFailed();
    return answer.value;
  }

  #run(task: () => Promise<void>, joining?: Connection): Promise<void> {
    this.#tasks++;
    this.#lastTask = this.#lastTask.then(async () => {
      try {
        if (this.#failed) joining?.close(CLOSE.tryAgain);
        else {
          await task();
          this.#snapshotIfDue();
          this.#versionIfDue(this.every.versionMs);
        }
      } catch (error) {
        joining?.close(CLOSE.tryAgain);
        this.#fail(error);
      }
      this.#tasks--;
      this.#checkDone();
    });
    return this.#lastTask;
  }

  /**
   * Called between two tasks, when the document is exactly what is in the database. The next task
   * doesn't wait for the snapshot, so people go on editing. A failure does no harm, because the edits
   * themselves are saved.
   */
  #snapshotIfDue() {
    const board = this.#board;
    if (!board || this.#snapshot || (board.tail < this.every.snapshotEdits && !board.damaged) || Date.now() < this.#nextSnapshot) return;
    // Counts as a task, so that the room stays until it is done.
    this.#tasks++;
    this.#snapshot = saveSnapshot(this.db, this.boardId, board)
      .then(() => removeCovered(this.db, this.boardId))
      .catch((err: unknown) => {
        if (err instanceof UnknownEdits) this.#outdated = true;
        this.#nextSnapshot = Date.now() + SNAPSHOT_RETRY_MS;
        this.log.warn({ err, boardId: this.boardId }, "Could not make a snapshot of a board; trying again later");
      })
      .finally(() => {
        this.#snapshot = null;
        this.#tasks--;
        this.#checkDone();
      });
  }

  /**
   * Saves an automatic version if the latest one is older than `age` and the board has changed since.
   * Like a snapshot, it takes the board as it is between two tasks, and nobody waits for it. If it
   * fails, only the history lacks something. Returns whether it has begun.
   */
  #versionIfDue(age: number): boolean {
    const board = this.#board;
    if (!board || this.#version || this.#outdated || this.#closing || board.lastId <= board.history.upTo) return false;
    if (Date.now() < Math.max(this.#nextVersion, board.history.at + age)) return false;
    this.#tasks++;
    const moment = momentOf(board);
    this.#version = this.db
      .$transaction(async (tx) => {
        await lockSaving(tx, this.boardId);
        // Another server may have made one meanwhile, or the board may just have been deleted.
        const history = await loadHistory(tx, this.boardId);
        const gone = !(await tx.board.findUnique({ where: { id: this.boardId }, select: { id: true } }));
        if (gone || history.upTo >= moment.lastId) return { createdAt: new Date(history.at), lastUpdateId: moment.lastId };
        return addVersion(tx, this.boardId, moment, board.owners, { id: randomUUID(), kind: "AUTO" });
      }, TRANSACTION)
      .then((row) => this.#noteVersion(row))
      .catch((err: unknown) => {
        this.#nextVersion = Date.now() + SNAPSHOT_RETRY_MS;
        this.log.warn({ err, boardId: this.boardId }, "Could not save a version of a board; trying again later");
      })
      .finally(() => {
        this.#version = null;
        this.#tasks--;
        this.#checkDone();
      });
    return true;
  }

  #noteVersion({ createdAt, lastUpdateId }: { createdAt: Date; lastUpdateId: bigint }) {
    const { history } = this.#board!;
    if (lastUpdateId < history.upTo) return;
    history.at = createdAt.getTime();
    history.upTo = lastUpdateId;
  }

  /** Whether the version exists already, because this request is a repeated one. */
  async #hasVersion(tx: Pick<Prisma.TransactionClient, "boardVersion">, id: string, kind: VersionKind): Promise<boolean> {
    const row = await tx.boardVersion.findUnique({ where: { id }, select: { boardId: true, kind: true } });
    if (row && (row.boardId !== this.boardId || row.kind !== kind)) throw new HttpError(409, "This ID is already in use");
    return row !== null;
  }

  #checkDone() {
    clearTimeout(this.#keepTimer);
    if (this.#tasks > 0 || this.#present.size > 0 || this.#failed) return;
    const wait = this.#keepUntil - Date.now();
    if (wait <= 0) return this.#versionIfDue(this.every.versionOnLeaveMs) ? undefined : this.onDone();
    this.#keepTimer = setTimeout(() => this.#checkDone(), wait);
    this.#keepTimer.unref();
  }

  /**
   * After a database error it is unclear what was saved. Everyone reconnects to a fresh room, which
   * loads what is really in the database, and their browsers send again what wasn't confirmed.
   */
  #fail(error: unknown) {
    this.#failed = true;
    const waiting = this.#waiting;
    this.#waiting = [];
    this.onDone(error);
    for (const edit of waiting) if (isApiEdit(edit)) edit.reject(new RoomFailed());
    for (const connection of [...this.#present.keys()]) this.#remove(connection, CLOSE.tryAgain);
  }

  #forget(connection: Connection) {
    this.#present.delete(connection);
    this.#presence.leave(connection);
  }

  #remove(connection: Connection, code: CloseCode) {
    this.#forget(connection);
    connection.close(code);
  }

  async #load(db: LoadDb = this.db): Promise<Loaded> {
    const stored = await loadBoard(db, this.boardId, this.log);
    const sessions = await db.boardSession.findMany({ where: { boardId: this.boardId } });
    return {
      ...stored,
      review: reviewChanges(stored.doc),
      owners: new Map(sessions.map(({ session, userId }) => [session, userId])),
      history: await loadHistory(db, this.boardId),
    };
  }

  /** The board as it is in the database now, with everything that other servers have saved. */
  async #current(db: LoadDb & Pick<PrismaClient, "$queryRaw"> = this.db): Promise<Loaded> {
    const board = this.#board;
    if (!board) return (this.#board = await this.#load(db));
    const later = this.#outdated ? null : await loadLater(db, this.boardId, board.lastId);
    if (later?.length === 0) return board;
    if (later) {
      const sessions = await db.boardSession.findMany({ where: { boardId: this.boardId } });
      const restored = await latestRestore(db, this.boardId);
      const update = Y.mergeUpdates(later.map(({ data }) => data));
      Y.applyUpdate(board.doc, update);
      board.review(); // The other server has already checked it.
      for (const { session, userId } of sessions) board.owners.set(session, userId);
      if (!isIncomplete(board.doc)) {
        board.tail += later.length;
        board.lastId = later.at(-1)!.id;
        this.#announce(board.history.restored?.id, restored);
        board.history.restored = restored;
        this.#sendAll(update);
        return board;
      }
      this.#outdated = true;
    }
    const known = Y.encodeStateVector(board.doc);
    const fresh = await this.#load(db);
    this.#adopt(fresh, known);
    return fresh;
  }

  /** Goes on with a copy that was just loaded. `known` is what people here have at least, if that is certain. */
  #adopt(fresh: Loaded, known?: Uint8Array) {
    const news = this.#board !== null && fresh.lastId > this.#board.lastId;
    if (news) this.#announce(this.#board!.history.restored?.id, fresh.history.restored);
    this.#board = fresh;
    this.#outdated = false;
    if (news) this.#sendAll(Y.encodeStateAsUpdate(fresh.doc, known));
  }

  /** Tells people about a restore they don't know of. Must come right before the update that shows it. */
  #announce(known: string | undefined, restored: History["restored"]) {
    if (!restored || restored.id === known) return;
    for (const connection of [...this.#present.keys()]) {
      if (connection.hearsRestores) connection.send({ type: "restored", ...restored });
      else this.#retire(connection);
    }
  }

  /**
   * Makes a tab that was opened before restores existed load the board afresh. Otherwise it would keep
   * undo steps that no longer fit, and could write restored text twice. It understands two things that
   * help: a role without the right to edit stops editing and undo at once, and `conflict` makes it
   * drop its copy and its undo history, and join again. In between, everything it has already made
   * still arrives and is saved, because its role here stays what it was.
   */
  #retire(connection: Connection) {
    const member = this.#present.get(connection);
    if (connection.hearsRestores || !member || member.retiring) return;
    connection.send({ type: "role", role: "VIEWER" });
    const start = (member.retiring = Date.now());
    const wait = () => {
      if (!this.#present.has(connection)) return;
      const now = Date.now();
      if (now - member.retiring! < RETIRE_MS.quiet && now - start < RETIRE_MS.longest) return void setTimeout(wait, 100).unref();
      void this.#run(async () => {
        if (this.#present.has(connection)) this.#remove(connection, CLOSE.conflict);
      });
    };
    setTimeout(wait, RETIRE_MS.quiet).unref();
  }

  #sendAll(update: Uint8Array) {
    for (const connection of [...this.#present.keys()]) connection.send(update);
  }

  async #saveWaiting() {
    let batch = this.#waiting;
    this.#waiting = [];
    const handled = batch;
    try {
      this.#board ??= await this.#load();
      while (batch.length > 0) {
        batch = batch.filter((edit) => isApiEdit(edit) || !this.#rejected.has(edit.from));
        if (batch.length === 0) break;
        try {
          await this.#save(batch);
          break;
        } catch (error) {
          if (!(error instanceof RejectedUpdate)) throw error;
          // The document may hold part of the rejected update, so load it again and save the others.
          this.#adopt(await this.#load());
          const { edit, code } = error;
          this.log.warn({ boardId: this.boardId, userId: userOf(edit), code }, "Refused an unacceptable board update");
          if (isApiEdit(edit)) {
            batch = batch.filter((other) => other !== edit);
            edit.reject(new HttpError(400, "The board can't store this change"));
          } else this.#reject(edit.from, code);
        }
      }
    } catch (error) {
      // #fail tells them, once a fresh room can take their place.
      this.#waiting.unshift(...batch.filter(isApiEdit));
      throw error;
    }
    for (const edit of handled) if (!isApiEdit(edit)) edit.from.handled(edit.update);
  }

  #reject(connection: Connection, code: CloseCode) {
    this.#rejected.add(connection);
    this.#remove(connection, code);
  }

  /**
   * Works on a fresh copy of the document, so a failure leaves the one everybody uses untouched.
   */
  async #import(by: Requester, objects: CanvasObject[]): Promise<ImportResult> {
    const { board, added } = await this.db.$transaction(async (tx) => {
      // Imports into one board wait for each other, even on two servers during a restart. The later
      // one then finds what the earlier one saved.
      await lockSaving(tx, this.boardId);
      const access = (await lockBoardAccess(tx, this.boardId, [by.userId])).get(by.userId);
      const refusal = refusalFor(by, access, "EDITOR");
      if (refusal) throw refusal;

      const board = await this.#load(tx);
      const { doc, owners } = board;
      const session = String(doc.clientID);
      // Practically impossible, but then the objects would count as someone else's work.
      if (owners.has(session)) throw new Error("Session number is taken");
      const before = Y.encodeStateVector(doc);
      const added = importObjects(doc, objects);
      if (added > 0) {
        if (!objects.every(({ id }) => isAcceptable(doc, id))) {
          throw new HttpError(422, "Some objects in this copy are too large. Nothing was imported.");
        }
        // The importer owns these objects like any others they made.
        owners.set(session, by.userId);
        await tx.boardSession.create({ data: { boardId: this.boardId, session, userId: by.userId } });
        const data = new Uint8Array(Y.encodeStateAsUpdate(doc, before));
        const { id } = await tx.boardUpdate.create({ data: { boardId: this.boardId, data }, select: { id: true } });
        board.lastId = id;
        board.tail++;
      }
      return { board, added };
    }, TRANSACTION);

    // Committed. Go on with the fresh copy, and send everyone here what is new in it.
    board.review();
    this.#adopt(board, this.#board ? Y.encodeStateVector(this.#board.doc) : undefined);
    return { added, known: objects.length - added };
  }

  /**
   * All the work is done before the transaction, with pauses, so that a large board neither runs into
   * the time limit nor keeps the server from answering others. The transaction only checks once more
   * and stores what is ready.
   *
   * Meanwhile the document is ahead of the database. Nobody can see that, because everything else on
   * this board waits for its turn. Whatever goes wrong, the document is thrown away and loaded again,
   * and people here stay connected.
   */
  async #restore(by: Requester, id: string, version: RestoreSource): Promise<RestoreAnswer> {
    const nothing = { changed: 0, removed: 0, returned: 0 };
    const board = await this.#current();
    const access = (await loadBoardAccess(this.db, this.boardId, [by.userId])).get(by.userId);
    const refusal = refusalFor(by, access, "EDITOR");
    if (refusal) throw refusal;
    if (await this.#hasVersion(this.db, id, "BEFORE_RESTORE")) return { ...nothing, beforeId: id };
    const count = countTogether(Object.values(readObjects(board.doc)), version.objects);
    if (count > RESTORE_LIMIT) throw new HttpError(413, `${tooLargeToRestore(count)} Nothing was changed.`);
    const before = await momentInSteps(board);

    try {
      const { doc, owners } = board;
      const session = this.#apiSession(by.userId);
      doc.clientID = session;
      const updates: Uint8Array[] = [];
      const collect = (part: Uint8Array) => updates.push(part);
      doc.on("update", collect);
      const steps = restoreInSteps(doc, version.objects);
      let step = steps.next();
      for (; !step.done; step = steps.next()) await pause();
      doc.off("update", collect);
      if (updates.length === 0) return { ...nothing, beforeId: null };

      // Who did what isn't checked, because taking back deletions of others is what a restore is for.
      const { damage, touched } = board.review();
      let fits = !damage && !isIncomplete(doc) && hasOnlyKnownParts(doc);
      let checked = 0;
      for (const object of touched) {
        fits &&= isAcceptable(doc, object);
        if (++checked % 200 === 0) await pause();
      }
      if (!fits) throw new HttpError(422, "This version can't be restored. Nothing was changed.");
      const update = new Uint8Array(Y.mergeUpdates(updates));

      const { lastId, saved, restored } = await this.db.$transaction(async (tx) => {
        await lockSaving(tx, this.boardId);
        const access = (await lockBoardAccess(tx, this.boardId, [by.userId])).get(by.userId);
        const refusal = refusalFor(by, access, "EDITOR");
        if (refusal) throw refusal;
        // Only while a new version is deployed: the other server has saved something meanwhile, which
        // would be missing in the version from before.
        if ((await loadLater(tx, this.boardId, before.lastId))?.length !== 0) {
          throw new HttpError(409, "The board was changed at the same moment. Nothing was restored. Please try again.");
        }
        const saved = await addVersion(tx, this.boardId, before, owners, {
          id, kind: "BEFORE_RESTORE", createdById: by.userId, restoredTo: version.createdAt,
        });
        if (!owners.has(String(session))) {
          await tx.boardSession.create({ data: { boardId: this.boardId, session: String(session), userId: by.userId } });
        }
        const row = await tx.boardUpdate.create({ data: { boardId: this.boardId, data: update }, select: { id: true } });
        return { lastId: row.id, saved, restored: await latestRestore(tx, this.boardId) };
      }, TRANSACTION);

      // Committed. Everyone here gets the news first and then the restored board.
      owners.set(String(session), by.userId);
      board.lastId = lastId;
      board.tail++;
      this.#noteVersion(saved);
      this.#announce(board.history.restored?.id, restored);
      board.history.restored = restored;
      this.#sendAll(update);
      return { ...step.value, beforeId: id };
    } catch (error) {
      // The session number may have been used for something that nobody will ever see.
      this.#apiSessions.delete(by.userId);
      // If it was saved after all, this also shows it to everyone. If this fails too, so does the room.
      this.#adopt(await this.#load());
      if (error instanceof HttpError) throw error;
      this.log.warn({ err: error, boardId: this.boardId }, "Could not restore a version of a board");
      if (await this.#hasVersion(this.db, id, "BEFORE_RESTORE")) return { ...nothing, beforeId: id };
      throw new HttpError(503, "The server couldn't finish restoring this version, so the board wasn't changed. You can try again.");
    }
  }

  /** Checks and saves a batch in one transaction, then sends it out. */
  async #save(batch: Edit[]) {
    const denied = new Map<Connection, CloseCode>();
    const added: { from: Connection | null; update: Uint8Array }[] = [];
    /** What to tell those who asked through the API, once this is saved. */
    const answers: (() => void)[] = [];
    const sessions: { boardId: string; session: string; userId: string }[] = [];
    const ids = await this.db.$transaction(async (tx) => {
      // First, so that this server and another one never check edits without knowing each other's.
      await lockSaving(tx, this.boardId);
      await this.#current(tx);
      // Asked from the database for every batch, never taken from memory.
      const access = await lockBoardAccess(tx, this.boardId, [...new Set(batch.map(userOf))]);
      for (const edit of batch) {
        const userId = userOf(edit);
        const from = isApiEdit(edit) ? null : edit.from;
        if (isApiEdit(edit)) {
          const refusal = refusalFor(edit.by, access.get(userId), "EDITOR");
          if (refusal) {
            answers.push(() => edit.reject(refusal));
            continue;
          }
        } else {
          const denial = liveDenial(edit.from, access.get(userId), "EDITOR");
          if (denial) {
            denied.set(edit.from, denial);
            continue;
          }
        }
        const { news, started, answer } = this.#apply(edit);
        if (answer) answers.push(answer);
        added.push(...news.map((update) => ({ from, update })));
        for (const session of started) sessions.push({ boardId: this.boardId, session, userId });
      }
      if (sessions.length > 0) await tx.boardSession.createMany({ data: sessions });
      if (added.length === 0) return [];
      return tx.boardUpdate.createManyAndReturn({
        data: added.map(({ update }) => ({ boardId: this.boardId, data: new Uint8Array(update) })),
        select: { id: true },
      });
    }, TRANSACTION);
    const board = this.#board!;
    board.tail += ids.length;
    for (const { id } of ids) if (id > board.lastId) board.lastId = id;

    // Committed. Tell the others, then the authors.
    for (const { from, update } of added) {
      for (const connection of [...this.#present.keys()]) if (connection !== from) connection.send(update);
    }
    for (const [connection, code] of denied) this.#reject(connection, code);
    const authors = new Set<Connection>();
    for (const edit of batch) {
      if (isApiEdit(edit)) continue;
      const member = this.#present.get(edit.from);
      if (!member) continue;
      member.saved++;
      authors.add(edit.from);
    }
    for (const author of authors) author.send({ type: "saved", count: this.#present.get(author)!.saved });
    for (const answer of answers) answer();
  }

  /**
   * Applies an edit if it is acceptable. Returns the part that is new, which is nothing for one that
   * was sent before, and the sessions that wrote for the first time and now belong to the sender.
   */
  #apply(edit: Edit): { news: Uint8Array[]; started: Set<string>; answer?: () => void } {
    const { doc, review, owners } = this.#board!;
    const userId = userOf(edit);
    const news: Uint8Array[] = [];
    const collect = (part: Uint8Array) => news.push(part);
    let answer: (() => void) | undefined;
    doc.on("update", collect);
    try {
      if (isApiEdit(edit)) {
        doc.clientID = this.#apiSession(userId);
        const value = doc.transact(() => edit.make(doc));
        answer = () => edit.resolve(value);
      } else Y.applyUpdate(doc, edit.update);
    } catch (error) {
      // An API edit that isn't possible, for example because the object is gone. It has changed nothing.
      if (isApiEdit(edit) && error instanceof HttpError && news.length === 0) {
        return { news, started: new Set(), answer: () => edit.reject(error) };
      }
      if (isApiEdit(edit)) throw error;
      throw new RejectedUpdate(edit, CLOSE.badMessage);
    } finally {
      doc.off("update", collect);
    }
    // Yjs sets aside whatever builds on something it doesn't have.
    const incomplete = doc.store.pendingStructs !== null || doc.store.pendingDs !== null;
    const { damage, actedAs, started, touched } = review();
    if (damage || incomplete) throw new RejectedUpdate(edit, CLOSE.conflict);
    // A session is claimed by writing with it first. One that has written before but has no owner on
    // record belongs to nobody.
    for (const session of started) if (!owners.has(session)) owners.set(session, userId);
    for (const session of actedAs) {
      if (owners.get(session) !== userId) throw new RejectedUpdate(edit, CLOSE.forged);
    }
    if (!hasOnlyKnownParts(doc) || ![...touched].every((id) => isAcceptable(doc, id))) {
      throw new RejectedUpdate(edit, CLOSE.invalid);
    }
    return { news, started, answer };
  }

  /** A session of this room for one person's API edits, so that they count as theirs like any other. */
  #apiSession(userId: string): number {
    const { doc, owners } = this.#board!;
    let session = this.#apiSessions.get(userId);
    // Taken by someone else is practically impossible, but then the edits would count as theirs.
    while (session === undefined || (owners.get(String(session)) ?? userId) !== userId || (doc.store.clients.has(session) && !owners.has(String(session)))) {
      session = randomInt(1, 2 ** 32);
    }
    this.#apiSessions.set(userId, session);
    return session;
  }
}

/** Why someone may not use the board through the API, or null if they may. */
function refusalFor(by: Requester, access: LiveAccess | undefined, needed: Role): HttpError | null {
  const denial = liveDenial({ expiresAt: Infinity, ...by }, access, needed);
  if (denial === null) return null;
  if (denial === CLOSE.noAccess) return new HttpError(404, "Board not found");
  if (denial === CLOSE.readOnly) return new HttpError(403, "You don't have permission to do this");
  return new HttpError(401, "Please sign in");
}
