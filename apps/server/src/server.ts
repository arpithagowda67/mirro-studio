import { createServer, type ServerResponse } from "node:http";
import { createGemini, createRunner, type AiModel } from "@mirro/ai";
import { createApp, type AppDeps } from "./app.ts";
import { createTokenService } from "./auth/tokens.ts";
import { createLive, type LiveOptions } from "./live/gateway.ts";

export type ServerDeps = Omit<AppDeps, "tokens" | "accessChanged" | "importBoard" | "boards" | "jobAdded"> & {
  live?: LiveOptions;
  /** Takes the place of Gemini in tests. */
  aiModel?: AiModel;
};

/**
 * In milliseconds: how long a stopping server waits for requests to be answered, then for edits to be
 * saved, and then for the last connections. Together well below the 30 seconds that Render allows.
 */
const STOP = { requests: 5_000, edits: 14_000, connections: 1_000 };

/** The whole API: HTTP requests and live connections on one port. */
export function createApi({ live: liveOptions, aiModel, ...deps }: ServerDeps) {
  const { config, db, log } = deps;
  const tokens = createTokenService(config.JWT_SECRET, db);
  const live = createLive({ ...liveOptions, db, tokens, log, webOrigins: config.WEB_ORIGIN });
  const runner =
    config.AI_IN_API && config.GEMINI_API_KEY
      ? createRunner({ db, model: aiModel ?? createGemini(config), settings: config, log })
      : undefined;
  const app = createApp({
    ...deps, tokens, accessChanged: live.accessChanged, importBoard: live.importBoard, boards: live.boards, jobAdded: () => runner?.wake(),
  });

  let stopping: Promise<void> | undefined;
  const answering = new Set<ServerResponse>();
  let allAnswered = () => {};
  const server = createServer((req, res) => {
    if (stopping) {
      // On a connection from before. Without this, someone who keeps asking would keep the server alive.
      res.writeHead(503, { "Content-Type": "application/json", "Retry-After": "2", Connection: "close" });
      res.end(JSON.stringify({ error: "The server is restarting. Please try again." }));
      return;
    }
    answering.add(res);
    res.once("close", () => {
      answering.delete(res);
      if (answering.size === 0) allAnswered();
    });
    app(req, res);
  });
  live.attach(server);

  async function stop() {
    const closed = new Promise<void>((resolve) => server.close(() => resolve()));
    for (const res of answering) if (!res.headersSent) res.setHeader("Connection", "close");
    const answered = new Promise<void>((resolve) => {
      allAnswered = resolve;
      if (answering.size === 0) resolve();
    });
    // It gives up at once, so this only takes as long as noting that in the database.
    const aiStopped = runner?.stop();
    if (!(await within(STOP.requests, Promise.all([answered, aiStopped])))) log.warn({ open: answering.size }, "Stopping before every request was answered");
    // Nothing confirmed is lost if this takes too long: browsers send again what wasn't confirmed.
    if (!(await within(STOP.edits, live.close()))) log.error("Stopping before every edit was saved");
    live.dropAll();
    server.closeAllConnections();
    await within(STOP.connections, closed);
  }

  return {
    server,
    /**
     * Takes no new requests or connections, finishes what has begun and saves the edits that have
     * arrived. The database must stay connected until then. It always ends, after 20 seconds at most.
     */
    close: () => (stopping ??= stop()),
  };
}

/** Waits for the work, but not longer than this. Tells whether it was done. */
async function within(ms: number, work: Promise<unknown>): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<false>((resolve) => (timer = setTimeout(resolve, ms, false)));
  try {
    return await Promise.race([work.then(() => true), late]);
  } finally {
    clearTimeout(timer);
  }
}
