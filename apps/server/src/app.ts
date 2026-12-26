import cors from "cors";
import express from "express";
import helmet from "helmet";
import type { Logger } from "pino";
import type { PrismaClient } from "@mirro/db";
import { requireAuth } from "./auth/middleware.ts";
import { authRoutes } from "./auth/routes.ts";
import type { TokenService } from "./auth/tokens.ts";
import { aiRoutes } from "./boards/ai.ts";
import { commentRoutes } from "./boards/comments.ts";
import { demoRoute } from "./boards/demo.ts";
import { evalObjectRoutes, evalSessionRoute } from "./boards/evaluation.ts";
import { importRoutes, isImportPath } from "./boards/import.ts";
import { boardRoutes } from "./boards/routes.ts";
import { sharingRoutes } from "./boards/sharing.ts";
import { versionRoutes } from "./boards/versions.ts";
import type { Config } from "./config.ts";
import { errorHandler, notFound } from "./errors.ts";
import type { AccessChanged, BoardAccess, ImportBoard } from "./live/gateway.ts";
import { notificationRoutes } from "./notifications.ts";
import { website } from "./website.ts";
import { workspaceRoutes } from "./workspaces/routes.ts";

export interface AppDeps {
  config: Config;
  db: PrismaClient;
  log: Logger;
  tokens: TokenService;
  accessChanged: AccessChanged;
  importBoard: ImportBoard;
  boards: BoardAccess;
  /** Called when an AI job is waiting. */
  jobAdded: () => void;
  authRateLimit?: number;
}

export function createApp({ config, db, log, tokens, accessChanged, importBoard, boards, jobAdded, authRateLimit = 30 }: AppDeps) {
  const app = express();
  // Decides which address the rate limits see. Always a number: `true` would believe any visitor.
  app.set("trust proxy", config.TRUST_PROXY);
  app.use(helmet());
  // The contest's tests may run in a web page of their own. These endpoints take tokens and no cookies, so
  // other pages can do nothing with them that any program couldn't.
  if (config.ENABLE_EVAL_API) app.use(["/api/eval/session", /^\/api\/boards\/[^/]+\/objects(?=\/|$)/], cors());
  app.use(cors({ origin: config.WEB_ORIGIN }));
  if (config.WEB_DIR) app.use(website(config.WEB_DIR));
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
  app.use("/api", demoRoute(db, tokens, boards, authRateLimit));
  if (config.ENABLE_EVAL_API) app.use("/api", evalSessionRoute(db, tokens, config.EVAL_RATE_LIMIT));
  // Everything below needs a signed-in user.
  app.use("/api", requireAuth(tokens));
  app.use("/api", workspaceRoutes(db, accessChanged));
  app.use("/api", boardRoutes(db, accessChanged, boards));
  app.use("/api", sharingRoutes(db, accessChanged));
  app.use("/api", importRoutes(db, importBoard));
  app.use("/api", versionRoutes(db, boards));
  app.use("/api", commentRoutes(db, boards));
  app.use("/api", notificationRoutes(db));
  app.use("/api", aiRoutes({ db, boards, config, jobAdded }));
  if (config.ENABLE_EVAL_API) app.use("/api", evalObjectRoutes(db, boards));

  app.use(notFound);
  app.use(errorHandler(log));
  return app;
}
