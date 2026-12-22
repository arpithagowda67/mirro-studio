import cors from "cors";
import express from "express";
import helmet from "helmet";
import type { Logger } from "pino";
import type { PrismaClient } from "@mirro/db";
import type { Config } from "./config.ts";
import { errorHandler, notFound } from "./errors.ts";

export interface AppDeps {
  config: Config;
  db: PrismaClient;
  log: Logger;
}

export function createApp({ config, db, log }: AppDeps) {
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

  app.use(notFound);
  app.use(errorHandler(log));
  return app;
}
