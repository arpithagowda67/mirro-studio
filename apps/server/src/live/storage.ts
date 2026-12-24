import { createHash } from "node:crypto";
import { Worker } from "node:worker_threads";
import * as Y from "yjs";
import type { Logger } from "pino";
import type { Prisma, PrismaClient } from "@mirro/db";

// How one board's document is kept in the database:
//
//   BoardUpdate    every saved edit, in order
//   BoardSnapshot  the whole document as it was after the edit `lastUpdateId`
//
// A board is loaded from its newest intact snapshot and the edits after it. An edit is removed only
// when two intact snapshots contain it, both committed and read back. So if the newest snapshot turns
// out to be damaged, the one before it and the edits since still give the complete board.

type Db = Pick<PrismaClient, "boardUpdate" | "boardSnapshot">;

/** A document that holds exactly what is in the database, and how much of that no snapshot has. */
export interface Stored {
  doc: Y.Doc;
  /** The last edit in the snapshot that this was loaded from, or 0 without one. */
  covered: bigint;
  /** How many edits were saved after that one, and the last of them. */
  tail: number;
  lastId: bigint;
  /** Newer snapshots exist but were damaged. A new one should take their place soon. */
  damaged: boolean;
}

/** In milliseconds: how long to wait for a database connection, and how long saving may take. */
const TRANSACTION = { maxWait: 5_000, timeout: 10_000 };
const DIGEST = 32;

/** Covers the board and the position too, so a snapshot that ended up in the wrong place counts as damaged. */
const digestOf = (boardId: string, lastUpdateId: bigint, update: Uint8Array) =>
  createHash("sha256").update(`${boardId}:${lastUpdateId}:`).update(update).digest();

const pack = (boardId: string, lastUpdateId: bigint, update: Uint8Array) =>
  new Uint8Array(Buffer.concat([digestOf(boardId, lastUpdateId, update), update]));

/** The document inside a snapshot, or null if it isn't what was once stored. */
function unpack(row: { boardId: string; lastUpdateId: bigint; state: Uint8Array }): Uint8Array | null {
  const update = row.state.subarray(DIGEST);
  return digestOf(row.boardId, row.lastUpdateId, update).equals(row.state.subarray(0, DIGEST)) ? update : null;
}

/** The document refers to something it doesn't contain. */
export const isIncomplete = (doc: Y.Doc) => doc.store.pendingStructs !== null || doc.store.pendingDs !== null;

/** Fails if the complete board can't be put together. It never returns part of one. */
export async function loadBoard(db: Db, boardId: string, log: Logger): Promise<Stored> {
  let snapshot: Uint8Array | null = null;
  let covered = 0n;
  let bad = 0;
  for (let before: bigint | undefined; ; bad++) {
    const row = await db.boardSnapshot.findFirst({
      where: { boardId, lastUpdateId: before === undefined ? undefined : { lt: before } },
      orderBy: { lastUpdateId: "desc" },
    });
    if (!row) break;
    snapshot = unpack(row);
    if (snapshot) {
      covered = row.lastUpdateId;
      break;
    }
    log.error({ boardId, snapshotId: row.id }, "A board snapshot is damaged; using what was saved before it");
    before = row.lastUpdateId;
  }
  // As long as there is only one snapshot, no edit has been removed yet, so they are enough by themselves.
  if (!snapshot && bad > 1) throw new Error(`All ${bad} snapshots of the board are damaged`);

  const rows = await db.boardUpdate.findMany({
    where: { boardId, id: { gt: covered } },
    orderBy: { id: "asc" },
    select: { id: true, data: true },
  });
  const doc = new Y.Doc();
  doc.transact(() => {
    if (snapshot) Y.applyUpdate(doc, snapshot);
    for (const { data } of rows) Y.applyUpdate(doc, data);
  });
  if (isIncomplete(doc)) throw new Error("Some saved edits of the board are missing");
  return { doc, covered, tail: rows.length, lastId: rows.at(-1)?.id ?? covered, damaged: bad > 0 };
}

/**
 * Makes every other server wait that wants to save to this board, until the transaction ends. So the
 * edits of a board are committed in the order of their IDs, and whoever has the lock can see them all.
 */
export const lockSaving = (tx: Prisma.TransactionClient, boardId: string) =>
  tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${boardId}, 0))`;

/**
 * The edits after `lastId`, which another server has saved. Null if some of them may have been removed
 * since, because snapshots have them. Then the whole board has to be loaded again.
 */
export async function loadLater(db: Pick<PrismaClient, "$queryRaw">, boardId: string, lastId: bigint) {
  // One statement, so that no edits can be removed between looking at the snapshots and at the edits.
  const rows = await db.$queryRaw<{ oldest: bigint | null; id: bigint | null; data: Uint8Array }[]>`
    SELECT s.oldest, u.id, u.data
    FROM (SELECT min("lastUpdateId") AS oldest FROM "BoardSnapshot" WHERE "boardId" = ${boardId}) s
    LEFT JOIN "BoardUpdate" u ON u."boardId" = ${boardId} AND u.id > ${lastId}
    ORDER BY u.id`;
  // Edits are removed only up to the oldest snapshot that is kept.
  if ((rows[0]?.oldest ?? 0n) > lastId) return null;
  return rows.flatMap(({ id, data }) => (id === null ? [] : [{ id, data }]));
}

/** What a new copy of the document contains that was loaded from these bytes alone. */
const tryOut = (update: Uint8Array) =>
  new Promise<Y.Snapshot>((resolve, reject) => {
    const thread = new Worker(new URL("./snapshotCheck.mjs", import.meta.url), { workerData: update, execArgv: [] });
    thread.once("message", (contents: Uint8Array) => resolve(Y.decodeSnapshot(contents)));
    thread.once("error", reject);
    thread.once("exit", () => reject(new Error("The snapshot check ended without a result")));
  });

/** Another server saved or removed edits that this one still counts on. */
export class UnknownEdits extends Error {}

/**
 * Stores the document as it is at the moment of the call. It may go on changing meanwhile, and edits
 * may go on being saved. If this fails, nothing is lost: the edits are all still there, and it can be
 * tried again later.
 */
export async function saveSnapshot(db: PrismaClient, boardId: string, board: Stored): Promise<void> {
  const { doc, covered, tail, lastId, damaged } = board;
  // Nothing may be awaited before these two, so that they show the same moment as `lastId`.
  const update = Y.encodeStateAsUpdate(doc);
  const contents = Y.snapshot(doc);
  if (!Y.equalSnapshots(await tryOut(update), contents)) throw new Error("The snapshot doesn't give back the same document");
  const state = pack(boardId, lastId, update);

  const saved = await db.$transaction(async (tx) => {
    // Saving an edit locks the board's row a little. This waits for every edit under way, also one
    // from another server during a restart, so that none with a lower number can turn up afterwards.
    const rows = await tx.$queryRaw<unknown[]>`SELECT id FROM "Board" WHERE id = ${boardId} FOR UPDATE`;
    if (rows.length === 0) return false; // The board has just been deleted.
    const known = await tx.boardUpdate.count({ where: { boardId, id: { gt: covered, lte: lastId } } });
    if (known !== tail) throw new UnknownEdits("The database has other edits than this server thinks");
    if (damaged) await tx.boardSnapshot.deleteMany({ where: { boardId, lastUpdateId: { gt: covered } } });
    const where = { boardId_lastUpdateId: { boardId, lastUpdateId: lastId } };
    await tx.boardSnapshot.upsert({ where, create: { boardId, lastUpdateId: lastId, state }, update: { state } });
    return true;
  }, TRANSACTION);
  if (!saved) return;
  board.covered = lastId;
  board.tail -= tail;
  board.damaged = false;
}

/** Removes edits that two intact snapshots contain, and the snapshots before those two. */
export async function removeCovered(db: PrismaClient, boardId: string): Promise<void> {
  const [latest, previous] = await db.boardSnapshot.findMany({ where: { boardId }, orderBy: { lastUpdateId: "desc" }, take: 2 });
  if (!latest || !previous || !unpack(latest) || !unpack(previous)) return;
  const removing: Prisma.PrismaPromise<unknown>[] = [
    db.boardUpdate.deleteMany({ where: { boardId, id: { lte: previous.lastUpdateId } } }),
    db.boardSnapshot.deleteMany({ where: { boardId, lastUpdateId: { lt: previous.lastUpdateId } } }),
  ];
  await db.$transaction(removing);
}
