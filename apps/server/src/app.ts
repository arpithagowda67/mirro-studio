import cors from "cors";
import express from "express";
import helmet from "helmet";
import type { Logger } from "pino";
import type { PrismaClient } from "@mirro/db";
import { requireAuth } from "./auth/middleware.ts";
import { authRoutes } from "./auth/routes.ts";
import { createTokenService } from "./auth/tokens.ts";
import { boardRoutes } from "./boards/routes.ts";
import { sharingRoutes } from "./boards/sharing.ts";
import type { Config } from "./config.ts";
import { errorHandler, notFound } from "./errors.ts";
import { workspaceRoutes } from "./workspaces/routes.ts";

export interface AppDeps {
  config: Config;
  db: PrismaClient;
  log: Logger;
  authRateLimit?: number;
}

export function createApp({ config, db, log, authRateLimit = 30 }: AppDeps) {
  const tokens = createTokenService(config.JWT_SECRET, db);
  const app = express();
  app.use(helmet());
  app.use(cors({ origin: config.WEB_ORIGIN }));
  app.use(express.json({ limit: "1mb" }));

  app.get("/api/health", async (_req, res) => {
    try {
      await db.$queryRaw`SELECT 1`;
      res.json({ status: "ok", database: "ok" });
    } catch (err) {
      log.error({ err }, "Health check could not reach the database");
      res.status(503).json({ status: "degraded", database: "unreachable" });
    }
  });

  app.use("/api", authRoutes({ db, tokens, authRateLimit }));
  // Everything below needs a signed-in user.
  app.use("/api", requireAuth(tokens));
  app.use("/api", workspaceRoutes(db));
  app.use("/api", boardRoutes(db));
  app.use("/api", sharingRoutes(db));

  app.use(notFound);
  app.use(errorHandler(log));
  return app;
}
