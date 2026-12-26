import { randomUUID } from "node:crypto";
import { Router, type Request } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import {
  byStackingOrder, COLORS, importObjects, LIMITS, OBJECT_TYPES, readObject, readObjects, topZ, writeChanges, zAbove,
  type CanvasObject, type Color, type ObjectType,
} from "@mirro/board";
import type { PrismaClient, Role } from "@mirro/db";
import { requireBoardRole } from "../access.ts";
import { currentUser, signInExpiry } from "../auth/middleware.ts";
import type { TokenService } from "../auth/tokens.ts";
import { HttpError } from "../errors.ts";
import type { BoardAccess } from "../live/gateway.ts";
import { boardText, idParam } from "../validation.ts";

// The endpoints that the contest's automated tests use. They exist only with ENABLE_EVAL_API=true.
// Paths, field names and answers are fixed by the contest and must not change.

/** How a new object looks when the request leaves something out. */
const DEFAULTS: Record<ObjectType, { w: number; h: number; color: Color }> = {
  sticky: { w: 200, h: 200, color: "yellow" },
  rect: { w: 180, h: 120, color: "blue" },
  ellipse: { w: 160, h: 160, color: "green" },
  text: { w: 260, h: 32, color: "slate" },
  connector: { w: 180, h: 0, color: "slate" },
  frame: { w: 480, h: 320, color: "slate" },
};

/** Far below what a board can store, so that there is always room above for new objects. */
const MAX_Z = 1_000_000;
function checkZ(z: number | undefined) {
  if (z !== undefined && Math.abs(z) > MAX_Z) throw new HttpError(400, `z must be between -${MAX_Z} and ${MAX_Z}`);
}

const number = z.number().min(-LIMITS.coordinate).max(LIMITS.coordinate);
const fields = z.object({
  x: number, y: number, w: number, h: number, z: number,
  text: boardText,
  color: z.enum(COLORS),
});
const type = z.enum(OBJECT_TYPES);
// Unknown fields are ignored. In particular nobody can set a deletion mark this way.
const newObject = fields.partial().extend({ type });
const changedFields = fields.partial().extend({ type: type.optional() });

/** An arrow may point any way, so its size may be negative. Anything else has to have a real size. */
function checkSize({ type, w, h }: Pick<CanvasObject, "type" | "w" | "h">) {
  if (type === "connector" ? w === 0 && h === 0 : w <= 0 || h <= 0) {
    throw new HttpError(400, type === "connector" ? "An arrow needs a length" : "w and h must be greater than 0");
  }
}

const publicObject = ({ id, type, x, y, w, h, text, color, z }: CanvasObject) => ({ id, type, x, y, w, h, text, color, z });

/** Creates a board with one user per role. Open to everyone, because it is what hands out the tokens. */
export function evalSessionRoute(db: PrismaClient, tokens: TokenService, limit: number): Router {
  const router = Router();
  const limiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Too many test boards. Please try again later." },
  });

  router.post("/eval/session", limiter, async (_req, res) => {
    const run = randomUUID();
    const { boardId, users } = await db.$transaction(async (tx) => {
      const createUser = (name: string, color: string) =>
        tx.user.create({
          // Not a password hash, so nobody can sign in with a password. The token is the only way.
          data: { name, color, email: `eval-${name.toLowerCase()}-${run}@example.test`, passwordHash: "none" },
        });
      const users = {
        OWNER: await createUser("Owner", "#e11d48"),
        EDITOR: await createUser("Editor", "#2563eb"),
        COMMENTER: await createUser("Commenter", "#16a34a"),
        VIEWER: await createUser("Viewer", "#7c3aed"),
      } satisfies Record<Role, unknown>;
      const workspace = await tx.workspace.create({
        data: { name: "Evaluation", members: { create: { userId: users.OWNER.id, role: "OWNER" } } },
      });
      const members = (Object.keys(users) as Role[]).map((role) => ({ userId: users[role].id, role }));
      const board = await tx.board.create({
        data: { workspaceId: workspace.id, title: "Evaluation board", createdById: users.OWNER.id, members: { create: members } },
      });
      return { boardId: board.id, users };
    });
    res.status(201).json({
      board_id: boardId,
      owner_token: await tokens.issue(users.OWNER, "7d"),
      editor_token: await tokens.issue(users.EDITOR, "7d"),
      commenter_token: await tokens.issue(users.COMMENTER, "7d"),
      viewer_token: await tokens.issue(users.VIEWER, "7d"),
    });
  });
  return router;
}

/** Reads and edits the objects of a board. Edits go into the same document as those made on the canvas. */
export function evalObjectRoutes(db: PrismaClient, boards: BoardAccess): Router {
  const router = Router();
  /**
   * Refuses early, so that someone without the right learns nothing about what is wrong with a
   * request. The role and the sign-in are checked again when it is the request's turn on the board:
   * for a GET right before reading, and for edits, with locks, in the transaction that saves them.
   */
  const authorize = async (req: Request, needed: Role) => {
    const { id: userId, tokenVersion } = currentUser(req);
    const boardId = idParam(req, "boardId");
    await requireBoardRole(db, userId, boardId, needed);
    return { boardId, by: { userId, tokenVersion, expiresAt: signInExpiry(req) } };
  };

  router.get("/boards/:boardId/objects", async (req, res) => {
    const { boardId, by } = await authorize(req, "VIEWER");
    const objects = await boards.read(boardId, by, readObjects);
    res.json({ objects: Object.values(objects).sort(byStackingOrder).map(publicObject) });
  });

  router.post("/boards/:boardId/objects", async (req, res) => {
    const { boardId, by } = await authorize(req, "EDITOR");
    const body = newObject.parse(req.body);
    const object = { id: randomUUID(), x: 0, y: 0, text: "", ...DEFAULTS[body.type], ...body };
    checkSize(object);
    checkZ(body.z);
    await boards.edit(boardId, by, (doc) => {
      const placed: CanvasObject = { ...object, z: body.z ?? zAbove(topZ(doc)) };
      // Adds nothing if it is there already, so trying again after an unclear failure is safe.
      importObjects(doc, [placed]);
    });
    res.status(201).json({ id: object.id });
  });

  router.patch("/boards/:boardId/objects/:objectId", async (req, res) => {
    const { boardId, by } = await authorize(req, "EDITOR");
    const { type, ...change } = changedFields.parse(req.body);
    if (Object.keys(change).length === 0) throw new HttpError(400, "There is nothing to change");
    const id = String(req.params.objectId);
    const object = await boards.edit(boardId, by, (doc) => {
      const current = readObject(doc, id);
      if (!current) throw new HttpError(404, "Object not found");
      if (type && type !== current.type) throw new HttpError(400, "The type of an object can't change");
      if (change.w !== undefined || change.h !== undefined) checkSize({ ...current, ...change });
      // An object may keep a z above the limit that it got by itself, so sending back what GET answered works.
      if (change.z !== current.z) checkZ(change.z);
      writeChanges(doc, { [id]: change });
      return publicObject(readObject(doc, id)!);
    });
    res.json(object);
  });

  return router;
}
