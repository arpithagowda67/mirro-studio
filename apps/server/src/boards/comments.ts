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
  /** The comment this one answers. A reply is always about the same object as its thread. */
  parentId: z.uuid().nullish().transform((id) => id ?? null),
  body: text(2000),
  mentions: z.array(z.uuid()).max(20).default([]),
});

const changedComment = z.object({ body: text(2000), resolved: z.boolean() }).partial();

const shown = {
  id: true, objectId: true, parentId: true, body: true, createdAt: true, updatedAt: true, resolvedAt: true,
  author: { select: { id: true, name: true, color: true } },
  mentions: { select: { user: { select: { id: true, name: true } } } },
} satisfies Prisma.CommentSelect;

type Row = Prisma.CommentGetPayload<{ select: typeof shown }>;
/** Saving a comment sets both times, a moment apart. */
const SAME_MOMENT_MS = 1000;
const publicComment = ({ mentions, updatedAt, ...comment }: Row) => ({
  ...comment,
  edited: updatedAt.getTime() - comment.createdAt.getTime() > SAME_MOMENT_MS,
  mentions: mentions.map(({ user }) => user),
});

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

  /** The comment a thread started with, given any comment of it, and everyone who has written in it. */
  async function findThread(id: string, boardId: string) {
    const answered = await db.comment.findFirst({ where: { id, boardId }, select: { id: true, parentId: true } });
    const thread = answered && (await db.comment.findUnique({
      where: { id: answered.parentId ?? answered.id },
      select: { id: true, objectId: true, authorId: true, replies: { distinct: ["authorId"], select: { authorId: true } } },
    }));
    if (!thread) throw new HttpError(404, "The comment you are replying to is no longer there");
    return { id: thread.id, objectId: thread.objectId, writers: [thread.authorId, ...thread.replies.map((reply) => reply.authorId)] };
  }

  router.post("/boards/:boardId/comments", async (req, res) => {
    const { id: authorId, tokenVersion } = currentUser(req);
    const boardId = idParam(req, "boardId");
    await requireBoardRole(db, authorId, boardId, "COMMENTER");
    const { id, body, mentions, parentId, ...about } = newComment.parse(req.body);
    // Before looking at the object, which may have been deleted since the first try.
    const repeated = await findRepeated(id, boardId, authorId);
    if (repeated) return void res.json({ comment: repeated });

    const thread = parentId === null ? null : await findThread(parentId, boardId);
    const objectId = thread ? thread.objectId : about.objectId;
    // A conversation may go on after its object was deleted.
    if (!thread && objectId !== null) {
      const by = { userId: authorId, tokenVersion, expiresAt: signInExpiry(req) };
      const exists = await boards.read(boardId, by, (doc) => readObject(doc, objectId) !== null);
      if (!exists) throw new HttpError(404, "This object is no longer on the board");
    }

    // Nobody has to be told about their own comment.
    const mentioned = [...new Set(mentions)].filter((userId) => userId !== authorId);
    // Whoever is mentioned is told that, and not also that there is a reply.
    const following = [...new Set(thread?.writers)].filter((userId) => userId !== authorId && !mentioned.includes(userId));
    try {
      const comment = await db.$transaction(async (tx) => {
        // Access can't change until this is saved, neither the author's nor that of the people mentioned.
        const access = await lockBoardAccess(tx, boardId, [authorId, ...mentioned, ...following].sort());
        const author = access.get(authorId);
        if (!author) throw new HttpError(404, "Board not found");
        assertRole(author.role, "COMMENTER");
        if (mentioned.some((userId) => !access.has(userId))) {
          throw new HttpError(422, "Someone you mentioned can't open this board. Nothing was posted.");
        }
        // Someone who has left the board since is simply not told.
        const told = [
          ...mentioned.map((userId) => ({ userId, boardId, type: "MENTION" as const })),
          ...following.filter((userId) => access.has(userId)).map((userId) => ({ userId, boardId, type: "REPLY" as const })),
        ];
        // There is something to talk about again.
        if (thread) await setResolved(tx, thread.id, null);
        return tx.comment.create({
          data: {
            id, boardId, objectId, parentId: thread?.id, authorId, body,
            mentions: { create: mentioned.map((userId) => ({ userId })) },
            notifications: { create: told },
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

  /** Changes the text of one's own comment, or marks a thread as resolved. Nobody is notified again. */
  router.patch("/boards/:boardId/comments/:commentId", async (req, res) => {
    const userId = currentUser(req).id;
    const boardId = idParam(req, "boardId");
    await requireBoardRole(db, userId, boardId, "COMMENTER");
    const { body, resolved } = changedComment.parse(req.body);
    const id = idParam(req, "commentId");
    const comment = await db.$transaction(async (tx) => {
      const { found } = await lockForChange(tx, boardId, id, userId);
      if (body !== undefined && found.authorId !== userId) throw new HttpError(403, "Only the author can edit a comment");
      if (resolved !== undefined && found.parentId !== null) throw new HttpError(400, "Only a whole conversation can be resolved");
      if (body !== undefined && body !== found.body) await tx.comment.update({ where: { id }, data: { body } });
      if (resolved !== undefined) await setResolved(tx, id, resolved ? new Date() : null);
      return tx.comment.findUniqueOrThrow({ where: { id }, select: shown });
    });
    boards.commentsChanged(boardId);
    res.json({ comment: publicComment(comment) });
  });

  /** Removes one's own comment, or as the board's owner anyone's. Replies go with the comment they answer. */
  router.delete("/boards/:boardId/comments/:commentId", async (req, res) => {
    const userId = currentUser(req).id;
    const boardId = idParam(req, "boardId");
    await requireBoardRole(db, userId, boardId, "COMMENTER");
    const id = idParam(req, "commentId");
    await db.$transaction(async (tx) => {
      const { found, role } = await lockForChange(tx, boardId, id, userId);
      if (role !== "OWNER") {
        if (found.authorId !== userId) throw new HttpError(403, "Only the author or the board's owner can delete a comment");
        if ((await tx.comment.count({ where: { parentId: id, authorId: { not: userId } } })) > 0) {
          throw new HttpError(409, "Others have replied to this. Resolve the conversation instead, or ask the board's owner to delete it.");
        }
      }
      await tx.comment.delete({ where: { id } });
    });
    boards.commentsChanged(boardId);
    res.status(204).end();
  });

  return router;
}

/** Keeps the time of the last edit, because this isn't one. */
const setResolved = (tx: Prisma.TransactionClient, id: string, at: Date | null) =>
  tx.$executeRaw`UPDATE "Comment" SET "resolvedAt" = ${at} WHERE id = ${id} AND ("resolvedAt" IS NULL) <> ${at === null}`;

/** The comment, which nobody else can change or answer until the transaction ends, and what this user may do now. */
async function lockForChange(tx: Prisma.TransactionClient, boardId: string, id: string, userId: string) {
  const access = (await lockBoardAccess(tx, boardId, [userId])).get(userId);
  if (!access) throw new HttpError(404, "Board not found");
  assertRole(access.role, "COMMENTER");
  await tx.$queryRaw`SELECT id FROM "Comment" WHERE id = ${id} FOR UPDATE`;
  const found = await tx.comment.findFirst({ where: { id, boardId }, select: { authorId: true, parentId: true, body: true } });
  if (!found) throw new HttpError(404, "This comment is no longer there");
  return { found, role: access.role };
}
