import { Router } from "express";
import { z } from "zod";
import { readObject } from "@mirro/board";
import type { Prisma, PrismaClient } from "@mirro/db";
import { assertRole, lockBoardAccess, requireBoardRole } from "../access.ts";
import { currentUser, signInExpiry } from "../auth/middleware.ts";
import { HttpError } from "../errors.ts";
import type { BoardAccess } from "../live/gateway.ts";
import { idParam, text } from "../validation.ts";

// Comments on a board or on one of its objects. They are not part of the shared document, so undo and
// restoring a version don't touch them, and a comment outlives the object it was written about.

const LIST_LIMIT = 500;

const newComment = z.object({
  // Chosen by the browser, so that it can safely repeat a request whose answer got lost.
  id: z.uuid(),
  objectId: z.string().min(1).max(100).nullish().transform((id) => id ?? null),
  body: text(2000),
  mentions: z.array(z.uuid()).max(20).default([]),
});

const shown = {
  id: true, objectId: true, body: true, createdAt: true,
  author: { select: { id: true, name: true, color: true } },
  mentions: { select: { user: { select: { id: true, name: true } } } },
} satisfies Prisma.CommentSelect;

type Row = Prisma.CommentGetPayload<{ select: typeof shown }>;
const publicComment = ({ mentions, ...comment }: Row) => ({ ...comment, mentions: mentions.map(({ user }) => user) });

const isTaken = (error: unknown) => error instanceof Error && "code" in error && error.code === "P2002";

export function commentRoutes(db: PrismaClient, boards: BoardAccess): Router {
  const router = Router();

  // The latest ones, oldest first.
  router.get("/boards/:boardId/comments", async (req, res) => {
    const boardId = idParam(req, "boardId");
    await requireBoardRole(db, currentUser(req).id, boardId, "VIEWER");
    const rows = await db.comment.findMany({
      where: { boardId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: LIST_LIMIT,
      select: shown,
    });
    res.json({ comments: rows.reverse().map(publicComment) });
  });

  /** A comment that this request has already created, if any. */
  async function findRepeated(id: string, boardId: string, authorId: string) {
    const row = await db.comment.findUnique({ where: { id }, select: { ...shown, boardId: true } });
    if (!row) return null;
    const { boardId: madeOn, ...comment } = row;
    if (madeOn !== boardId || comment.author.id !== authorId) throw new HttpError(409, "This ID is already in use");
    return publicComment(comment);
  }

  router.post("/boards/:boardId/comments", async (req, res) => {
    const { id: authorId, tokenVersion } = currentUser(req);
    const boardId = idParam(req, "boardId");
    await requireBoardRole(db, authorId, boardId, "COMMENTER");
    const { id, objectId, body, mentions } = newComment.parse(req.body);
    // Before looking at the object, which may have been deleted since the first try.
    const repeated = await findRepeated(id, boardId, authorId);
    if (repeated) return void res.json({ comment: repeated });

    if (objectId !== null) {
      const by = { userId: authorId, tokenVersion, expiresAt: signInExpiry(req) };
      const exists = await boards.read(boardId, by, (doc) => readObject(doc, objectId) !== null);
      if (!exists) throw new HttpError(404, "This object is no longer on the board");
    }

    // Nobody has to be told about their own comment.
    const mentioned = [...new Set(mentions)].filter((userId) => userId !== authorId);
    try {
      const comment = await db.$transaction(async (tx) => {
        // Access can't change until this is saved, neither the author's nor that of the people mentioned.
        const access = await lockBoardAccess(tx, boardId, [authorId, ...mentioned].sort());
        const author = access.get(authorId);
        if (!author) throw new HttpError(404, "Board not found");
        assertRole(author.role, "COMMENTER");
        if (mentioned.some((userId) => !access.has(userId))) {
          throw new HttpError(422, "Someone you mentioned can't open this board. Nothing was posted.");
        }
        return tx.comment.create({
          data: {
            id, boardId, objectId, authorId, body,
            mentions: { create: mentioned.map((userId) => ({ userId })) },
            notifications: { create: mentioned.map((userId) => ({ userId, boardId, type: "MENTION" as const })) },
          },
          select: shown,
        });
      });
      boards.commentsChanged(boardId);
      res.status(201).json({ comment: publicComment(comment) });
    } catch (error) {
      // The same request arrived twice at the same moment, and the other one was first.
      const other = isTaken(error) && (await findRepeated(id, boardId, authorId));
      if (!other) throw error;
      res.json({ comment: other });
    }
  });

  return router;
}
