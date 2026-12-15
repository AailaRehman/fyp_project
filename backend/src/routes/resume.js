import { Router } from "express";
import multer from "multer";
import rateLimit from "express-rate-limit";
import { env } from "../config/env.js";
import { Resume as ResumeModel } from "../models/Resume.js";
import { makeResumeController } from "../controllers/resumeController.js";
import { requireAuth, requireRole } from "../middleware/auth.js";

export function makeResumeRouter({ Resume = ResumeModel, now, maxMb = env.MAX_RESUME_MB, maxPages = env.MAX_RESUME_PAGES, limit = 20 } = {}) {
  const router = Router();
  const c = makeResumeController({ Resume, now, maxPages });
  // Memory only, one file, a size limit: nothing is written to disk and a huge upload is cut off while it arrives.
  const single = multer({ storage: multer.memoryStorage(), limits: { fileSize: maxMb * 1024 * 1024, files: 1, fields: 2, parts: 3 } }).single("resume");
  const upload = (req, res, next) =>
    single(req, res, (err) => {
      if (!err) return next();
      if (err instanceof multer.MulterError) return res.status(err.code === "LIMIT_FILE_SIZE" ? 413 : 400).json({ error: err.code === "LIMIT_FILE_SIZE" ? "file_too_large" : "bad_upload" });
      return next(err);
    });
  const limiter = rateLimit({ windowMs: 60 * 60 * 1000, limit, standardHeaders: true, legacyHeaders: false, message: { error: "too_many_requests" } });
  const owner = [requireAuth, requireRole("candidate")];
  router.post("/parse-resume", ...owner, limiter, upload, c.parse);
  router.get("/resume", ...owner, c.get);
  router.delete("/resume", ...owner, c.remove);
  return router;
}
