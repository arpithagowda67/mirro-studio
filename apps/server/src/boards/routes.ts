import { Router } from "express";
import { z } from "zod";
import type { Prisma, PrismaClient, Role } from "@mirro/db";
import { effectiveBoardRole, membershipsOf, requireBoardRole, requireWorkspaceRole } from "../access.ts";
import { currentUser } from "../auth/middleware.ts";
import type { AccessChanged, BoardAccess } from "../live/gateway.ts";
import { idParam, text } from "../validation.ts";

const titleBody = z.object({ title: text(120) });
const listQuery = z.object({
  q: z.union([z.literal("").transform(() => undefined), text(120)]).optional(),
  workspaceId: z.uuid().optional(),
});
const LIST_LIMIT = 100;

type BoardWithWorkspace = Prisma.BoardGetPayload<{ include: { workspace: true } }>;

const publicBoard = (board: BoardWithWorkspace, role: Role) => ({
  id: board.id,
  title: board.title,
  role,
  updatedAt: board.updatedAt,
  workspace: { id: board.workspaceId, name: board.workspace.name },
});

export function boardRoutes(db: PrismaClient, accessChanged: AccessChanged, boards: BoardAccess): Router {
  const router = Router();

  // Every board the user can open, most recently changed first.
  router.get("/boards", async (req, res) => {
    const userId = currentUser(req).id;
    const { q, workspaceId } = listQuery.parse(req.query);
    const boards = await db.board.findMany({
      where: {
        workspaceId,
        title: q && { contains: q, mode: "insensitive" },
        OR: [{ workspace: { members: { some: { userId } } } }, { members: { some: { userId } } }],
      },
      include: membershipsOf(userId),
      orderBy: { updatedAt: "desc" },
      take: LIST_LIMIT,
    });
    res.json({
      boards: boards.flatMap((board) => {
        const role = effectiveBoardRole(board.workspace.members[0]?.role, board.members[0]?.role);
        return role ? [publicBoard(board, role)] : [];
      }),
    });
  });

  router.post("/workspaces/:workspaceId/boards", async (req, res) => {
    const userId = currentUser(req).id;
    const workspaceId = idParam(req, "workspaceId");
    await requireWorkspaceRole(db, userId, workspaceId, "EDITOR");
    const { title } = titleBody.parse(req.body);
    const board = await db.board.create({
      // The creator owns the board, even if they are only an editor in the workspace.
      data: { workspaceId, title, createdById: userId, members: { create: { userId, role: "OWNER" } } },
      include: { workspace: true },
    });
    res.status(201).json({ board: publicBoard(board, "OWNER") });
  });

  router.get("/boards/:boardId", async (req, res) => {
    const { board, role } = await requireBoardRole(db, currentUser(req).id, idParam(req, "boardId"), "VIEWER");
    // The browser asks for this while it opens its live connection, which takes longer.
    boards.prepare(board.id);
    res.json({ board: publicBoard(board, role) });
  });

  router.patch("/boards/:boardId", async (req, res) => {
    const id = idParam(req, "boardId");
    const { role } = await requireBoardRole(db, currentUser(req).id, id, "EDITOR");
    const { title } = titleBody.parse(req.body);
    const board = await db.board.update({ where: { id }, data: { title }, include: { workspace: true } });
    res.json({ board: publicBoard(board, role) });
  });

  router.delete("/boards/:boardId", async (req, res) => {
    const id = idParam(req, "boardId");
    await requireBoardRole(db, currentUser(req).id, id, "OWNER");
    await db.board.deleteMany({ where: { id } });
    await accessChanged({ boardId: id });
    res.status(204).end();
  });

  return router;
}
