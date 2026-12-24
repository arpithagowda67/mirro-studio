import { randomBytes } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import type { PrismaClient } from "@mirro/db";
import { effectiveBoardRole, hasRole, membershipsOf, requireBoardRole } from "../access.ts";
import { currentUser } from "../auth/middleware.ts";
import { HttpError } from "../errors.ts";
import type { AccessChanged } from "../live/gateway.ts";
import { publicUser } from "../users.ts";
import { email, idParam, role } from "../validation.ts";

const memberBody = z.object({ email, role });
const roleBody = z.object({ role });
// Ownership has to be given to a person by name, never through a link anyone could forward.
const linkBody = z.object({ role: role.exclude(["OWNER"]) });

/** Who can open a board: its people and its share links. Managing either takes a board owner. */
export function sharingRoutes(db: PrismaClient, accessChanged: AccessChanged): Router {
  const router = Router();

  router.get("/boards/:boardId/members", async (req, res) => {
    const id = idParam(req, "boardId");
    await requireBoardRole(db, currentUser(req).id, id, "VIEWER");
    const board = await db.board.findUniqueOrThrow({
      where: { id },
      include: {
        members: { include: { user: true }, orderBy: { createdAt: "asc" } },
        workspace: { include: { members: { include: { user: true }, orderBy: { createdAt: "asc" } } } },
      },
    });
    const boardRoles = new Map(board.members.map((m) => [m.userId, m.role]));
    const workspaceRoles = new Map(board.workspace.members.map((m) => [m.userId, m.role]));
    const users = new Map([...board.workspace.members, ...board.members].map((m) => [m.userId, m.user]));
    res.json({
      members: [...users.values()].map((user) => ({
        ...publicUser(user),
        role: effectiveBoardRole(workspaceRoles.get(user.id), boardRoles.get(user.id)),
        workspaceRole: workspaceRoles.get(user.id) ?? null,
        hasBoardRole: boardRoles.has(user.id),
      })),
    });
  });

  /** Sets a board role. Workspace owners are refused because a board role would not affect them. */
  async function setBoardRole(boardId: string, workspaceId: string, userId: string, newRole: z.infer<typeof role>) {
    const inWorkspace = await db.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId, userId } },
    });
    if (inWorkspace?.role === "OWNER") {
      throw new HttpError(409, "Workspace owners always own every board in it");
    }
    await db.boardMember.upsert({
      where: { boardId_userId: { boardId, userId } },
      create: { boardId, userId, role: newRole },
      update: { role: newRole },
    });
    await accessChanged({ boardId, userId });
  }

  router.post("/boards/:boardId/members", async (req, res) => {
    const boardId = idParam(req, "boardId");
    const { board } = await requireBoardRole(db, currentUser(req).id, boardId, "OWNER");
    const body = memberBody.parse(req.body);
    const user = await db.user.findUnique({ where: { email: body.email } });
    if (!user) throw new HttpError(404, "No Mirro account uses this email. Send them a share link instead.");
    await setBoardRole(boardId, board.workspaceId, user.id, body.role);
    res.status(201).json({ member: { ...publicUser(user), role: body.role } });
  });

  router.patch("/boards/:boardId/members/:userId", async (req, res) => {
    const boardId = idParam(req, "boardId");
    const userId = idParam(req, "userId");
    const { board } = await requireBoardRole(db, currentUser(req).id, boardId, "OWNER");
    const body = roleBody.parse(req.body);
    // Only people who can already open the board; new people are added by email.
    const known = await db.board.findUnique({ where: { id: boardId }, include: membershipsOf(userId) });
    if (!known?.members[0] && !known?.workspace.members[0]) throw new HttpError(404, "Member not found");
    await setBoardRole(boardId, board.workspaceId, userId, body.role);
    res.status(204).end();
  });

  // Removes the board role. Workspace members fall back to their workspace role.
  router.delete("/boards/:boardId/members/:userId", async (req, res) => {
    const boardId = idParam(req, "boardId");
    const userId = idParam(req, "userId");
    await requireBoardRole(db, currentUser(req).id, boardId, "OWNER");
    const { count } = await db.boardMember.deleteMany({ where: { boardId, userId } });
    await accessChanged({ boardId, userId });
    if (count === 0) throw new HttpError(404, "Member not found");
    res.status(204).end();
  });

  router.get("/boards/:boardId/share-links", async (req, res) => {
    const boardId = idParam(req, "boardId");
    await requireBoardRole(db, currentUser(req).id, boardId, "OWNER");
    const links = await db.shareLink.findMany({
      where: { boardId, revokedAt: null },
      select: { id: true, token: true, role: true },
      orderBy: { createdAt: "asc" },
    });
    res.json({ links });
  });

  router.post("/boards/:boardId/share-links", async (req, res) => {
    const boardId = idParam(req, "boardId");
    await requireBoardRole(db, currentUser(req).id, boardId, "OWNER");
    const body = linkBody.parse(req.body);
    const link = await db.shareLink.create({
      data: { boardId, role: body.role, token: randomBytes(24).toString("base64url") },
      select: { id: true, token: true, role: true },
    });
    res.status(201).json({ link });
  });

  router.delete("/boards/:boardId/share-links/:linkId", async (req, res) => {
    const boardId = idParam(req, "boardId");
    const id = idParam(req, "linkId");
    await requireBoardRole(db, currentUser(req).id, boardId, "OWNER");
    const { count } = await db.shareLink.updateMany({
      where: { id, boardId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (count === 0) throw new HttpError(404, "Link not found");
    res.status(204).end();
  });

  async function findLink(token: unknown, userId: string) {
    const link =
      typeof token === "string" && /^[\w-]{32}$/.test(token)
        ? await db.shareLink.findUnique({
            where: { token },
            include: { board: { include: membershipsOf(userId) } },
          })
        : null;
    if (!link || link.revokedAt) throw new HttpError(404, "This link is invalid or has been turned off");
    return link;
  }

  router.get("/share/:token", async (req, res) => {
    const link = await findLink(req.params.token, currentUser(req).id);
    res.json({ title: link.board.title, role: link.role });
  });

  router.post("/share/:token/join", async (req, res) => {
    const userId = currentUser(req).id;
    const { board, boardId, role: linkRole } = await findLink(req.params.token, userId);
    const current = effectiveBoardRole(board.workspace.members[0]?.role, board.members[0]?.role);
    // A link can raise someone's role but never lower it.
    if (!current || !hasRole(current, linkRole)) {
      await db.boardMember.upsert({
        where: { boardId_userId: { boardId, userId } },
        create: { boardId, userId, role: linkRole },
        update: { role: linkRole },
      });
      await accessChanged({ boardId, userId });
    }
    res.json({ boardId });
  });

  return router;
}
