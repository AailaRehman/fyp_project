import { Router, raw } from "express";
import { env } from "../config/env.js";
import { Interview as InterviewModel } from "../models/Interview.js";
import { Recording as RecordingModel } from "../models/Recording.js";
import { createStorage } from "../services/storage/index.js";
import { makeMediaController } from "../controllers/mediaController.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { verifyFileToken } from "../services/fileToken.js";
import { MAX_CHUNK_BYTES, MAX_IMAGE_BYTES } from "../services/media.js";

/** Downloads accept the login token OR a short link token (?ft=...) made for this one interview. */
export function fileAuth(req, res, next) {
  if (req.query.ft !== undefined) {
    const t = verifyFileToken(req.query.ft);
    if (!t || t.interviewId !== req.params.id) return res.status(401).json({ error: "invalid_token" });
    req.auth = { userId: t.userId, role: t.role };
    return next();
  }
  return requireAuth(req, res, () => requireRole("candidate")(req, res, next)); // TODO Step 12: recruiters
}

export function makeMediaRouter({
  Interview = InterviewModel,
  Recording = RecordingModel,
  storage = createStorage({ driver: env.STORAGE_DRIVER, dir: env.UPLOADS_DIR }),
  now,
  maxRecordingMb = env.MAX_RECORDING_MB,
} = {}) {
  const router = Router();
  const c = makeMediaController({ Interview, Recording, storage, now, maxRecordingBytes: maxRecordingMb * 1024 * 1024 });
  const owner = [requireAuth, requireRole("candidate")];
  const image = raw({ type: () => true, limit: MAX_IMAGE_BYTES });
  const chunk = raw({ type: () => true, limit: MAX_CHUNK_BYTES });

  router.get("/:id/files-token", ...owner, c.fileToken);
  router.put("/:id/reference-photo", ...owner, image, c.putReference);
  router.get("/:id/reference-photo", fileAuth, c.getReference);
  router.put("/:id/events/:seq/evidence/:kind", ...owner, image, c.putEvidence);
  router.get("/:id/events/:seq/evidence/:kind", fileAuth, c.getEvidence);
  router.put("/:id/recording/:phase/chunks/:seq", ...owner, chunk, c.putChunk);
  router.post("/:id/recording/:phase/finish", ...owner, c.finishRecording);
  router.get("/:id/recording/:phase", fileAuth, c.recordingInfo);
  router.get("/:id/recording/:phase/video", fileAuth, c.video);
  return router;
}
