import { resolve } from "node:path";
import express, { Router } from "express";

/** Serves the built website. Page addresses such as /boards/123 exist only in the browser, so they all get index.html. */
export function website(folder: string) {
  const root = resolve(folder);
  const router = Router();
  // The build puts a hash of the content in these names, so a browser can keep them for good.
  router.use("/assets", express.static(`${root}/assets`, { immutable: true, maxAge: "1y", fallthrough: false }));
  router.use(express.static(root));
  router.get(/^(?!\/api(\/|$))/, (_req, res) => res.sendFile("index.html", { root }));
  return router;
}
