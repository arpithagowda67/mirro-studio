import { createServer } from "node:http";
import { createApp, type AppDeps } from "./app.ts";
import { createTokenService } from "./auth/tokens.ts";
import { createLive, type LiveOptions } from "./live/gateway.ts";

export type ServerDeps = Omit<AppDeps, "tokens" | "accessChanged" | "importBoard" | "boards"> & { live?: LiveOptions };

/** The whole API: HTTP requests and live connections on one port. */
export function createApi({ live: liveOptions, ...deps }: ServerDeps) {
  const { config, db, log } = deps;
  const tokens = createTokenService(config.JWT_SECRET, db);
  const live = createLive({ ...liveOptions, db, tokens, log, webOrigins: config.WEB_ORIGIN });
  const server = createServer(createApp({ ...deps, tokens, accessChanged: live.accessChanged, importBoard: live.importBoard, boards: live.boards }));
  live.attach(server);
  return {
    server,
    /** Finishes requests and saves edits that have arrived. The database must stay connected until then. */
    async close() {
      const closed = new Promise<void>((resolve) => server.close(() => resolve()));
      await live.close();
      await closed;
    },
  };
}
