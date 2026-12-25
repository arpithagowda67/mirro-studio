import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { gunzip, gzip } from "node:zlib";
import * as Y from "yjs";
import { isCanvasObject, readObject, readObjects, type CanvasObject, type Restored } from "@mirro/board";
import type { Prisma, PrismaClient, VersionKind } from "@mirro/db";
import type { Stored } from "./storage.ts";

// The history that people see. A version holds the visible objects of a board at one moment, as plain
// data. It has nothing to do with BoardSnapshot, which the server needs to load the board: whatever
// happens to a version, the board itself is safe.

type Db = Pick<PrismaClient, "board" | "boardVersion">;

/** How many versions of each kind a board keeps. The oldest go first, but manual ones never go by themselves. */
export const KEEP: Record<VersionKind, number> = { AUTO: 40, BEFORE_RESTORE: 10, MANUAL: 20 };

const DIGEST = 32;
const zip = promisify(gzip);
const unzip = promisify(gunzip);

/** Covers the IDs too, so that content that ended up in the wrong place counts as damaged. */
const digestOf = (boardId: string, versionId: string, data: Uint8Array) =>
  createHash("sha256").update(`${boardId}:${versionId}:`).update(data).digest();

/** The objects of a version, or null if it isn't what was once stored. */
export async function unpackVersion(row: { id: string; boardId: string; state: Uint8Array }): Promise<CanvasObject[] | null> {
  const data = row.state.subarray(DIGEST);
  if (!digestOf(row.boardId, row.id, data).equals(row.state.subarray(0, DIGEST))) return null;
  try {
    const objects: unknown = JSON.parse((await unzip(data)).toString());
    return Array.isArray(objects) && objects.every(isCanvasObject) ? objects : null;
  } catch {
    return null;
  }
}

/** A board at one moment. Taking it is not interrupted by anything, so it never mixes two moments. */
export interface Moment {
  json: string;
  count: number;
  vector: Uint8Array;
  lastId: bigint;
}
export function momentOf({ doc, lastId }: Stored): Moment {
  const objects = Object.values(readObjects(doc));
  return { json: JSON.stringify(objects), count: objects.length, vector: Y.encodeStateVector(doc), lastId };
}

/** Lets the server do other things, such as answering people on other boards. */
export const pause = () => new Promise<void>((resolve) => setImmediate(resolve));

/** The same with pauses, compressed already. Nobody may change the document until it is done. */
export async function momentInSteps({ doc, lastId }: Stored): Promise<Moment & { data: Uint8Array }> {
  const parts: string[] = [];
  let step = 0;
  for (const id of [...doc.getMap("objects").keys()]) {
    const object = readObject(doc, id);
    if (object) parts.push(JSON.stringify(object));
    if (++step % 200 === 0) await pause();
  }
  const json = `[${parts.join(",")}]`;
  return { json, count: parts.length, vector: Y.encodeStateVector(doc), lastId, data: await zip(json) };
}

/** What a room has to know about the versions of its board. */
export interface History {
  /** When the latest version was made, or the board if there is none, and the last edit in it. */
  at: number;
  upTo: bigint;
  /** The latest restore. */
  restored: Restored | null;
}

export async function latestRestore(db: Db, boardId: string): Promise<Restored | null> {
  const row = await db.boardVersion.findFirst({
    where: { boardId, kind: "BEFORE_RESTORE" },
    orderBy: [{ lastUpdateId: "desc" }, { createdAt: "desc" }],
    select: { id: true, restoredTo: true, createdBy: { select: { name: true } } },
  });
  return row && { id: row.id, by: row.createdBy?.name ?? null, to: row.restoredTo!.toISOString() };
}

const latest = (db: Db, boardId: string) =>
  db.boardVersion.findFirst({
    where: { boardId },
    orderBy: [{ lastUpdateId: "desc" }, { createdAt: "desc" }],
    select: { lastUpdateId: true, createdAt: true, vector: true },
  });

export async function loadHistory(db: Db, boardId: string): Promise<History> {
  const newest = await latest(db, boardId);
  const at = newest?.createdAt ?? (await db.board.findUnique({ where: { id: boardId }, select: { createdAt: true } }))?.createdAt;
  return {
    at: at?.getTime() ?? Date.now(),
    upTo: newest?.lastUpdateId ?? 0n,
    // Without any version, there was no restore either.
    restored: newest && (await latestRestore(db, boardId)),
  };
}

/** Everyone who has written something since the earlier moment. */
function writersSince(before: Uint8Array | null | undefined, now: Uint8Array, owners: ReadonlyMap<string, string>): string[] {
  const known = before ? Y.decodeStateVector(before) : new Map<number, number>();
  const sessions = [...Y.decodeStateVector(now)].filter(([session, clock]) => clock > (known.get(session) ?? 0));
  return [...new Set(sessions.flatMap(([session]) => owners.get(String(session)) ?? []))];
}

export interface NewVersion {
  id: string;
  kind: VersionKind;
  name?: string;
  createdById?: string;
  restoredTo?: Date;
}

/** Stores a version and removes the oldest ones that are too many. Call it while holding `lockSaving`. */
export async function addVersion(
  tx: Prisma.TransactionClient, boardId: string, moment: Moment & { data?: Uint8Array }, owners: ReadonlyMap<string, string>, version: NewVersion,
) {
  const data = moment.data ?? (await zip(moment.json));
  const before = await latest(tx, boardId);
  const row = await tx.boardVersion.create({
    data: {
      ...version,
      boardId,
      state: new Uint8Array(Buffer.concat([digestOf(boardId, version.id, data), data])),
      objectCount: moment.count,
      lastUpdateId: moment.lastId,
      vector: new Uint8Array(moment.vector),
      contributors: writersSince(before?.vector, moment.vector, owners),
      createdAt: new Date(),
    },
    select: { id: true, createdAt: true, lastUpdateId: true },
  });
  if (version.kind !== "MANUAL") {
    const old = await tx.boardVersion.findMany({
      where: { boardId, kind: version.kind },
      orderBy: [{ lastUpdateId: "desc" }, { createdAt: "desc" }],
      skip: KEEP[version.kind],
      select: { id: true },
    });
    if (old.length > 0) await tx.boardVersion.deleteMany({ where: { id: { in: old.map(({ id }) => id) } } });
  }
  return row;
}
