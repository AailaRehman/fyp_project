import { Router } from "express";
import rateLimit from "express-rate-limit";
import { Resume as ResumeModel } from "../models/Resume.js";
import { env } from "../config/env.js";
import { Interview as InterviewModel } from "../models/Interview.js";
import { makeAiClient } from "../services/aiClient.js";
import { makeInterviewController } from "../controllers/interviewController.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { shuffleList } from "../services/shuffle.js";

export function makeInterviewRouter({
  Interview = InterviewModel,
  ai = makeAiClient(),
  now,
  limitSeconds = env.MCQ_SECONDS,
  startLimit = 20,
  voiceQuestions = env.INTERVIEW_QUESTIONS,
  idleMinutes = env.INTERVIEW_IDLE_MINUTES,
  violationLimit = env.AUTO_SUBMIT_AFTER_VIOLATIONS, // 0 = never submit automatically
  maxEvidence = env.MAX_EVIDENCE_PER_INTERVIEW,
  thresholds = { reviewPoints: env.INTEGRITY_REVIEW_POINTS, highPoints: env.INTEGRITY_HIGH_POINTS },
  shuffleOptions = env.SHUFFLE_MCQ_OPTIONS,
  requireReferencePhoto = env.REQUIRE_REFERENCE_PHOTO,
  requireScreenShare = env.REQUIRE_SCREEN_SHARE,
  retentionDays = env.EVIDENCE_RETENTION_DAYS,
  Resume = ResumeModel,
} = {}) {
  const router = Router();
  const c = makeInterviewController({ Interview, ai, now, limitSeconds, voiceQuestions, idleMinutes, violationLimit, maxEvidence, thresholds, shuffle: shuffleOptions ? shuffleList : null, requireReferencePhoto, requireScreenShare, retentionDays, Resume });
  // Every start calls the AI service, so starts are limited to protect the free quota.
  const startLimiter = rateLimit({
    windowMs: 60 * 60 * 1000,
    limit: startLimit,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "too_many_requests" },
  });
  router.use(requireAuth, requireRole("candidate"));
  router.post("/start", startLimiter, c.start);
  router.get("/history", c.history);
  router.get("/:id", c.get);
  router.post("/:id/mcq/begin", c.begin);
  router.post("/:id/mcq/answer", c.answer);
  router.post("/:id/voice/start", c.startVoice);
  router.post("/:id/voice/answer", c.answerVoice);
  router.post("/:id/violations", c.reportViolation);
  router.post("/:id/events", c.reportEvent);
  router.post("/:id/coverage", c.reportCoverage);
  return router;
}
