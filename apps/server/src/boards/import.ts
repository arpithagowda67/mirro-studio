import express, { Router, type RequestHandler } from "express";
import { z } from "zod";
import { COLORS, LIMITS, OBJECT_TYPES, type CanvasObject } from "@mirro/board";
import type { PrismaClient } from "@mirro/db";
import { requireBoardRole } from "../access.ts";
import { currentUser } from "../auth/middleware.ts";
import { HttpError } from "../errors.ts";
import type { ImportBoard } from "../live/gateway.ts";
import { idParam } from "../validation.ts";

/** A browser keeps at most about 5 million characters per website, so this fits almost every old copy. */
const MAX_BODY = "6mb";
const MAX_OBJECTS = 10_000;

/** The import route reads its own body, after checking who is asking. */
export const isImportPath = (path: string) => /^\/api\/boards\/[^/]+\/import\/?$/i.test(path);

const number = z.number().min(-LIMITS.coordinate).max(LIMITS.coordinate);
/**
 * Exactly what boards contained before they were shared. Unknown fields are refused, not dropped:
 * among them could be a deletion mark in someone else's name.
 */
const oldObject = z.strictObject({
  id: z.uuid(),
  type: z.enum(OBJECT_TYPES),
  x: number, y: number, w: number, h: number, z: number,
  text: z.string().max(LIMITS.text),
  color: z.enum(COLORS),
}) satisfies z.ZodType<CanvasObject>;
const importBody = z.object({ objects: z.array(z.unknown()) });

function readObjects(body: unknown): CanvasObject[] {
  const parsed = importBody.safeParse(body);
  if (!parsed.success) throw new HttpError(422, "This isn't a copy of a board. Nothing was imported.");
  const { objects } = parsed.data;
  if (objects.length === 0) throw new HttpError(422, "This copy is empty. Nothing was imported.");
  if (objects.length > MAX_OBJECTS) {
    throw new HttpError(413, `This copy has more than ${MAX_OBJECTS} objects, which is too many. Nothing was imported.`);
  }
  const valid = objects.flatMap((object) => oldObject.safeParse(object).data ?? []);
  const invalid = objects.length - valid.length;
  if (invalid > 0) {
    throw new HttpError(422, `${invalid} of the ${objects.length} objects in this copy can't be read. Nothing was imported.`);
  }
  if (new Set(valid.map(({ id }) => id)).size < valid.length) {
    throw new HttpError(422, "This copy has the same object twice. Nothing was imported.");
  }
  return valid;
}

/** Adds a browser's old copy of a board, from before boards were shared, to the shared board. */
export function importRoutes(db: PrismaClient, importBoard: ImportBoard): Router {
  const router = Router();
  // Checked before reading up to 6 MB, and again in the transaction that saves the import.
  const mayImport: RequestHandler = async (req, _res, next) => {
    await requireBoardRole(db, currentUser(req).id, idParam(req, "boardId"), "EDITOR");
    next();
  };
  const readBody = express.json({ limit: MAX_BODY });
  const readCopy: RequestHandler = (req, res, next) =>
    readBody(req, res, (err?: unknown) => {
      const tooLarge = err instanceof Error && "status" in err && err.status === 413;
      next(tooLarge ? new HttpError(413, "This copy is too large to import. Nothing was imported.") : err);
    });

  router.post("/boards/:boardId/import", mayImport, readCopy, async (req, res) => {
    const { id: userId, tokenVersion } = currentUser(req);
    res.json(await importBoard(idParam(req, "boardId"), { userId, tokenVersion }, readObjects(req.body)));
  });
  return router;
}
