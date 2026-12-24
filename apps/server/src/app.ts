import cors from "cors";
import express from "express";
import helmet from "helmet";
import type { Logger } from "pino";
import type { PrismaClient } from "@mirro/db";
import { requireAuth } from "./auth/middleware.ts";
import { authRoutes } from "./auth/routes.ts";
import type { TokenService } from "./auth/tokens.ts";
import { importRoutes, isImportPath } from "./boards/import.ts";
import { boardRoutes } from "./boards/routes.ts";
import { sharingRoutes } from "./boards/sharing.ts";
import type { Config } from "./config.ts";
import { errorHandler, notFound } from "./errors.ts";
import type { AccessChanged, ImportBoard } from "./live/gateway.ts";
import { workspaceRoutes } from "./workspaces/routes.ts";

export interface AppDeps {
  config: Config;
  db: PrismaClient;
  log: Logger;
  tokens: TokenService;
  accessChanged: AccessChanged;
  importBoard: ImportBoard;
  authRateLimit?: number;
}

export function createApp({ config, db, log, tokens, accessChanged, importBoard, authRateLimit = 30 }: AppDeps) {
  const app = express();
  app.use(helmet());
  app.use(cors({ origin: config.WEB_ORIGIN }));
  const readJson = express.json({ limit: "1mb" });
  app.use((req, res, next) => (isImportPath(req.path) ? next() : readJson(req, res, next)));

  app.get("/api/health", async (_req, res) => {
    try {
      await db.$queryRaw`SELECT 1`;
      res.json({ status: "ok", database: "ok" });
    } catch (err) {
      log.error({ err }, "Health check could not reach the database");
      res.status(503).json({ status: "degraded", database: "unreachable" });
    }
  });

  app.use("/api", authRoutes({ db, tokens, accessChanged, authRateLimit }));
  // Everything below needs a signed-in user.
  app.use("/api", requireAuth(tokens));
  app.use("/api", workspaceRoutes(db, accessChanged));
  app.use("/api", boardRoutes(db, accessChanged));
  app.use("/api", sharingRoutes(db, accessChanged));
  app.use("/api", importRoutes(db, importBoard));

  app.use(notFound);
  app.use(errorHandler(log));
  return app;
}
