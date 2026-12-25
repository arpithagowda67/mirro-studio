import { Router } from "express";
import { z } from "zod";
import type { Prisma, PrismaClient } from "@mirro/db";
import { currentUser } from "./auth/middleware.ts";

const LIST_LIMIT = 50;
const readBody = z.object({ ids: z.array(z.uuid()).min(1).max(100).optional() });

/** This user's notifications, without those about boards they can no longer open. */
const visibleTo = (userId: string) =>
  ({
    userId,
    board: { OR: [{ members: { some: { userId } } }, { workspace: { members: { some: { userId } } } }] },
  }) satisfies Prisma.NotificationWhereInput;

/** What someone else did that concerns the user, such as mentioning them in a comment. */
export function notificationRoutes(db: PrismaClient): Router {
  const router = Router();

  router.get("/notifications", async (req, res) => {
    const where = visibleTo(currentUser(req).id);
    const [rows, unread] = await Promise.all([
      db.notification.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: LIST_LIMIT,
        select: {
          id: true, type: true, readAt: true, createdAt: true,
          board: { select: { id: true, title: true } },
          comment: { select: { id: true, body: true, author: { select: { name: true, color: true } } } },
        },
      }),
      db.notification.count({ where: { ...where, readAt: null } }),
    ]);
    res.json({ notifications: rows, unread });
  });

  // The given ones, or all of them. IDs that belong to someone else are ignored.
  router.post("/notifications/read", async (req, res) => {
    const { ids } = readBody.parse(req.body ?? {});
    await db.notification.updateMany({
      where: { ...visibleTo(currentUser(req).id), readAt: null, id: ids && { in: ids } },
      data: { readAt: new Date() },
    });
    res.status(204).end();
  });

  return router;
}
