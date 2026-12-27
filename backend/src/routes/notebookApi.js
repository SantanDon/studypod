import express from "express";
import documentRoutes from "./documents.js";
import notebookRoutes from "./notebooks.js";
import podcastRoutes from "./podcasts.js";
import studioRoutes from "./studio.js";

const router = express.Router();

// Match before running each router's auth middleware. Unlike use(path, ...),
// all keeps the notebook ID in the path for the child router.
router.all(["/:id/documents", "/:id/documents/*"], documentRoutes);
router.all(
  ["/studio/podcasts/recent", "/:id/studio/podcasts", "/:id/studio/podcasts/*"],
  podcastRoutes,
);
router.all(["/:id/studio", "/:id/studio/*"], studioRoutes);
router.use(notebookRoutes);

export default router;
