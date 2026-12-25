import { Router } from "express";
import { z } from "zod";
import { RESTORE_LIMIT, tooLargeToRestore } from "@mirro/board";
import type { PrismaClient } from "@mirro/db";
import { requireBoardRole } from "../access.ts";
import { currentUser, signInExpiry } from "../auth/middleware.ts";
import { HttpError } from "../errors.ts";
import type { BoardAccess } from "../live/gateway.ts";
import { unpackVersion } from "../live/versions.ts";
import { idParam, text } from "../validation.ts";

// The version history of a board. Viewers can't see it, because it may show what was removed on purpose.
// Saving and restoring check the role again inside the transaction that does it.

// The browser chooses the IDs, so that it can safely repeat a request whose answer got lost.
const newVersion = z.object({ id: z.uuid(), name: z.union([z.literal("").transform(() => undefined), text(80)]).optional() });
const newRestore = z.object({ restoreId: z.uuid() });

const shown = {
  id: true, kind: true, name: true, objectCount: true, contributors: true, restoredTo: true, createdAt: true,
  createdBy: { select: { name: true } },
} as const;

export function versionRoutes(db: PrismaClient, boards: BoardAccess): Router {
  const router = Router();

  /** Versions as the browser gets them, with names in place of user IDs. */
  async function list(where: { boardId: string; id?: string }) {
    const rows = await db.boardVersion.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: shown });
    const ids = [...new Set(rows.flatMap(({ contributors }) => contributors))];
    const users = await db.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } });
    const names = new Map(users.map(({ id, name }) => [id, name]));
    return rows.map(({ createdBy, contributors, ...version }) => ({
      ...version,
      createdBy: createdBy?.name ?? null,
      contributors: contributors.flatMap((id) => names.get(id) ?? []),
    }));
  }

  async function open(boardId: string, id: string) {
    const row = await db.boardVersion.findFirst({ where: { id, boardId }, select: { id: true, boardId: true, state: true, createdAt: true } });
    if (!row) throw new HttpError(404, "This version no longer exists");
    const objects = await unpackVersion(row);
    if (!objects) throw new HttpError(422, "This version is damaged and can't be used. The board itself is not affected.");
    return { objects, createdAt: row.createdAt };
  }

  router.get("/boards/:boardId/versions", async (req, res) => {
    const boardId = idParam(req, "boardId");
    await requireBoardRole(db, currentUser(req).id, boardId, "COMMENTER");
    res.json({ versions: await list({ boardId }) });
  });

  router.get("/boards/:boardId/versions/:versionId", async (req, res) => {
    const boardId = idParam(req, "boardId");
    const id = idParam(req, "versionId");
    await requireBoardRole(db, currentUser(req).id, boardId, "COMMENTER");
    const { objects } = await open(boardId, id);
    const [version] = await list({ boardId, id });
    if (!version) throw new HttpError(404, "This version no longer exists");
    res.json({ version, objects });
  });

  router.post("/boards/:boardId/versions", async (req, res) => {
    const { id: userId, tokenVersion } = currentUser(req);
    const boardId = idParam(req, "boardId");
    await requireBoardRole(db, userId, boardId, "EDITOR");
    const { id, name } = newVersion.parse(req.body);
    await boards.saveVersion(boardId, { userId, tokenVersion, expiresAt: signInExpiry(req) }, id, name);
    const [version] = await list({ boardId, id });
    if (!version) throw new HttpError(404, "This version no longer exists");
    res.status(201).json({ version });
  });

  router.post("/boards/:boardId/versions/:versionId/restore", async (req, res) => {
    const { id: userId, tokenVersion } = currentUser(req);
    const boardId = idParam(req, "boardId");
    const versionId = idParam(req, "versionId");
    await requireBoardRole(db, userId, boardId, "EDITOR");
    const { restoreId } = newRestore.parse(req.body);
    // A repeated request. The version may be gone by now, as the restore itself can push out the oldest one.
    const done = await db.boardVersion.findFirst({ where: { id: restoreId, boardId, kind: "BEFORE_RESTORE" }, select: { id: true } });
    if (done) return void res.json({ changed: 0, removed: 0, returned: 0, beforeId: done.id });
    const size = await db.boardVersion.findFirst({ where: { id: versionId, boardId }, select: { objectCount: true } });
    // Before even unpacking it. The board's own objects are counted when it is this restore's turn.
    if (size && size.objectCount > RESTORE_LIMIT) throw new HttpError(413, `${tooLargeToRestore(size.objectCount)} Nothing was changed.`);
    const version = await open(boardId, versionId);
    res.json(await boards.restore(boardId, { userId, tokenVersion, expiresAt: signInExpiry(req) }, restoreId, version));
  });

  // Only what someone saved by hand. The others go by themselves.
  router.delete("/boards/:boardId/versions/:versionId", async (req, res) => {
    const boardId = idParam(req, "boardId");
    const id = idParam(req, "versionId");
    await requireBoardRole(db, currentUser(req).id, boardId, "OWNER");
    const { count } = await db.boardVersion.deleteMany({ where: { id, boardId, kind: "MANUAL" } });
    if (count === 0) throw new HttpError(404, "There is no saved version with this ID");
    res.status(204).end();
  });

  return router;
}
