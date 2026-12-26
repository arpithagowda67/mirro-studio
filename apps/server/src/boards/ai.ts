import { createHash } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { AiError, buildJob, expireJobs, MAX_NOTES, type AiSettings } from "@mirro/ai";
import { readObjects, type Objects } from "@mirro/board";
import type { AiJob, PrismaClient, Role } from "@mirro/db";
import { requireBoardRole } from "../access.ts";
import { currentUser, signInExpiry } from "../auth/middleware.ts";
import { HttpError } from "../errors.ts";
import type { BoardAccess } from "../live/gateway.ts";
import { idParam, text } from "../validation.ts";

// The AI features. A request only queues a job. Its result is a proposal that a person reviews and
// then applies from the canvas, as an ordinary edit that the live connection checks like any other.

const HOUR = 60 * 60 * 1000;

const newJob = z.discriminatedUnion("type", [
  z.object({ type: z.literal("CLUSTER"), noteIds: z.array(z.string().min(1).max(100)).min(2).max(MAX_NOTES) }),
  z.object({ type: z.literal("DIAGRAM"), prompt: text(2000) }),
  z.object({ type: z.literal("SUMMARY") }),
  z.object({ type: z.literal("CRITIQUE") }),
]);
/** What it takes to ask the AI. Commenters may, because neither a summary nor a critique changes the board by itself. */
const NEEDED: Record<z.infer<typeof newJob>["type"], Role> = { CLUSTER: "EDITOR", DIAGRAM: "EDITOR", SUMMARY: "COMMENTER", CRITIQUE: "COMMENTER" };

const shown = { include: { user: { select: { name: true } } }, omit: { input: true } } as const;
type ShownJob = Omit<AiJob, "input"> & { user: { name: string } | null };
const publicJob = ({ id, type, status, progress, result, error, createdAt, user, userId }: ShownJob, by: string) => ({
  id, type, status, progress, result, error, createdAt, by: user?.name ?? null, mine: userId === by,
});

interface AiDeps {
  db: PrismaClient;
  boards: BoardAccess;
  config: AiSettings;
  jobAdded: () => void;
}

export function aiRoutes({ db, boards, config, jobAdded }: AiDeps): Router {
  const router = Router();
  const available = !!config.GEMINI_API_KEY;

  function collect(body: z.infer<typeof newJob>, objects: Objects) {
    try {
      return buildJob(body, objects, config.AI_MAX_INPUT_CHARS);
    } catch (error) {
      throw error instanceof AiError ? new HttpError(400, error.message) : error;
    }
  }

  /** The latest jobs on a board. Everyone on it may see them, so that every editor can apply or undo a result. */
  router.get("/boards/:boardId/ai/jobs", async (req, res) => {
    const user = currentUser(req);
    const boardId = idParam(req, "boardId");
    await requireBoardRole(db, user.id, boardId, "VIEWER");
    await expireJobs(db, config, boardId);
    const jobs = await db.aiJob.findMany({ where: { boardId }, orderBy: { createdAt: "desc" }, take: 10, ...shown });
    res.json({ available, jobs: jobs.map((job) => publicJob(job, user.id)) });
  });

  router.get("/boards/:boardId/ai/jobs/:jobId", async (req, res) => {
    const user = currentUser(req);
    const boardId = idParam(req, "boardId");
    const id = idParam(req, "jobId");
    await requireBoardRole(db, user.id, boardId, "VIEWER");
    await expireJobs(db, config, boardId);
    const job = await db.aiJob.findFirst({ where: { id, boardId }, ...shown });
    if (!job) throw new HttpError(404, "Not found");
    res.json({ job: publicJob(job, user.id) });
  });

  router.post("/boards/:boardId/ai/jobs", async (req, res) => {
    const user = currentUser(req);
    const boardId = idParam(req, "boardId");
    // Two steps, so that someone without access learns nothing about what is wrong with a request.
    const { role } = await requireBoardRole(db, user.id, boardId, "COMMENTER");
    const body = newJob.parse(req.body);
    if (role === "COMMENTER" && NEEDED[body.type] !== "COMMENTER") throw new HttpError(403, "You don't have permission to do this");
    if (!available) throw new HttpError(503, "The AI features aren't set up on this server.");

    const by = { userId: user.id, tokenVersion: user.tokenVersion, expiresAt: signInExpiry(req) };
    // Only the reading happens in the room: an error in there would disconnect everyone on the board.
    const objects = await boards.read(boardId, by, readObjects);
    const input = collect(body, objects);
    // Recognises a second click. What the board says may differ slightly between the two.
    const same = body.type === "CLUSTER" ? { ...body, noteIds: [...body.noteIds].sort() } : body;
    const key = createHash("sha256").update(JSON.stringify(same)).digest("hex");

    await expireJobs(db, config, boardId);
    const { job, added } = await db.$transaction(async (tx) => {
      // One at a time, or simultaneous requests could all fit under the same limit.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(4100, 1)`;
      const active = await tx.aiJob.findFirst({ where: { boardId, userId: user.id, status: { in: ["PENDING", "PROCESSING"] } }, include: shown.include });
      if (active) {
        if ((active.input as { key?: string }).key === key) return { job: active, added: false };
        throw new HttpError(409, "The AI is still working on your last request for this board. Please wait for it.");
      }
      const since = (ms: number) => ({ gte: new Date(Date.now() - ms) });
      if ((await tx.aiUsage.count({ where: { userId: user.id, createdAt: since(HOUR) } })) >= config.AI_USER_HOURLY_LIMIT) {
        throw new HttpError(429, `You can ask the AI ${config.AI_USER_HOURLY_LIMIT} times an hour. Please try again later.`);
      }
      if ((await tx.aiUsage.count({ where: { createdAt: since(24 * HOUR) } })) >= config.AI_DAILY_LIMIT) {
        throw new HttpError(429, "The AI has reached its free limit for today. Please try again tomorrow.");
      }
      await tx.aiUsage.create({ data: { userId: user.id } });
      await tx.aiUsage.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - 48 * HOUR) } } });
      const job = await tx.aiJob.create({ data: { boardId, userId: user.id, type: body.type, input: { ...input, key } }, include: shown.include });
      return { job, added: true };
    });
    if (added) jobAdded();
    res.status(added ? 202 : 200).json({ job: publicJob(job, user.id) });
  });

  return router;
}
