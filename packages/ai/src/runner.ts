import type { Logger } from "pino";
import type { AiJob, PrismaClient } from "@mirro/db";
import { AiError, type AiModel } from "./gemini.ts";
import type { AiSettings } from "./settings.ts";
import { openTask } from "./tasks.ts";

const MINUTE = 60_000;
/** How long a job may wait for its turn. After that, no worker seems to be running. */
const MAX_WAIT = 5 * MINUTE;
const RESTARTED = "The server restarted while the AI was working. Please try again.";

/**
 * Ends jobs that nobody is working on any more, for example because the process was killed. They are
 * not started again by themselves, because the first try may have used up quota already.
 */
export async function expireJobs(db: Pick<PrismaClient, "aiJob">, settings: AiSettings, boardId?: string): Promise<void> {
  const before = (ms: number) => ({ lt: new Date(Date.now() - ms) });
  await db.aiJob.updateMany({
    where: { boardId, status: "PENDING", createdAt: before(MAX_WAIT) },
    data: { status: "FAILED", error: "The AI didn't get to this in time. Please try again later." },
  });
  await db.aiJob.updateMany({
    where: { boardId, status: "PROCESSING", updatedAt: before(settings.AI_TIMEOUT_SECONDS * 1000 + MINUTE) },
    data: { status: "FAILED", error: RESTARTED },
  });
}

interface RunnerDeps {
  db: PrismaClient;
  model: AiModel;
  settings: AiSettings;
  log: Logger;
  /** How often to look for new jobs by itself. Leave it out where `wake` is called for each job. */
  pollMs?: number;
}

/**
 * Works through the waiting jobs, one after another. It only stores proposals and never touches a
 * board. Several runners can share a database, because each job is claimed by exactly one.
 */
export function createRunner({ db, model, settings, log, pollMs }: RunnerDeps) {
  const stopped = new AbortController();
  const started: number[] = [];
  let running: Promise<void> | undefined;
  let again = false;

  /** Waits until another request fits into this minute. False if the runner was stopped meanwhile. */
  async function hasTurn(): Promise<boolean> {
    while (!stopped.signal.aborted) {
      while (started.length > 0 && started[0]! <= Date.now() - MINUTE) started.shift();
      if (started.length < settings.AI_REQUESTS_PER_MINUTE) return true;
      await sleep(started[0]! + MINUTE - Date.now(), stopped.signal);
    }
    return false;
  }

  async function claim(): Promise<AiJob | undefined> {
    for (;;) {
      const next = await db.aiJob.findFirst({ where: { status: "PENDING", createdAt: { gte: new Date(Date.now() - MAX_WAIT) } }, orderBy: { createdAt: "asc" } });
      if (!next) return undefined;
      const { count } = await db.aiJob.updateMany({
        where: { id: next.id, status: "PENDING" },
        data: { status: "PROCESSING", progress: 20, attempts: { increment: 1 } },
      });
      if (count === 1) return next;
    }
  }

  async function process(job: AiJob) {
    const update = (data: Parameters<typeof db.aiJob.updateMany>[0]["data"]) =>
      // A job that has been ended meanwhile stays as it is, and a deleted one is no error.
      db.aiJob.updateMany({ where: { id: job.id, status: "PROCESSING" }, data });
    const begin = Date.now();
    try {
      const task = openTask(job.type, job.input);
      started.push(begin);
      const answer = await ask(task.request);
      await update({ progress: 80 });
      const result = task.finish(answer);
      await update({ status: "COMPLETED", progress: 100, result: JSON.parse(JSON.stringify(result)) });
      log.info({ jobId: job.id, type: job.type, ms: Date.now() - begin }, "AI job done");
    } catch (error) {
      const known = error instanceof AiError;
      // Not the error itself if it is unknown: it could contain the request.
      log.warn({ jobId: job.id, type: job.type, ms: Date.now() - begin, reason: known ? error.reason : (error as Error)?.name }, "AI job failed");
      await update({ status: "FAILED", error: known ? error.message : "Something went wrong. Please try again." });
    }
  }

  /** Asks once, and gives up after the time limit or when stopped, even if the model ignores the signal. */
  async function ask(request: Omit<Parameters<AiModel>[0], "signal">): Promise<string> {
    const call = new AbortController();
    let giveUp = () => {};
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ended = new Promise<never>((_resolve, reject) => {
      const end = (error: AiError) => (reject(error), call.abort());
      giveUp = () => end(new AiError("stopped", RESTARTED));
      timer = setTimeout(() => end(new AiError("timeout", "The AI took too long to answer. Please try again.")), settings.AI_TIMEOUT_SECONDS * 1000);
    });
    ended.catch(() => {});
    stopped.signal.addEventListener("abort", giveUp);
    if (stopped.signal.aborted) giveUp();
    try {
      return await Promise.race([ended, model({ ...request, signal: call.signal })]);
    } finally {
      clearTimeout(timer);
      stopped.signal.removeEventListener("abort", giveUp);
    }
  }

  async function run() {
    do {
      again = false;
      while (await hasTurn()) {
        const job = await claim();
        if (!job) break;
        await process(job);
      }
    } while (again && !stopped.signal.aborted);
  }

  /** Looks for waiting jobs now, unless it is already working through them. */
  function wake() {
    if (stopped.signal.aborted) return;
    again = true;
    running ??= run()
      .catch((err: unknown) => log.error({ err }, "Could not work on the AI jobs"))
      .finally(() => {
        running = undefined;
        // Something may have arrived between the last look and now.
        if (again) wake();
      });
  }

  const poll = pollMs === undefined ? undefined : setInterval(wake, pollMs);
  // Jobs may be left from before a restart.
  wake();

  return {
    wake,
    /** Gives up on the current job, which is marked as failed. Waiting jobs stay for the next start. */
    async stop() {
      clearInterval(poll);
      stopped.abort();
      await running;
    },
  };
}
export type Runner = ReturnType<typeof createRunner>;

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done);
  });
}
