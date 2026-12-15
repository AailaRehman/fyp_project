import { z } from "zod";

const schema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  PORT: z.coerce.number().default(5000),
  MONGO_URI: z.string().min(1),
  JWT_SECRET: z.string().min(32, "JWT_SECRET must be at least 32 chars"),
  AI_SERVICE_URL: z.string().url(),
  CLIENT_URL: z.string().url(),
  MCQ_SECONDS: z.coerce.number().int().min(5).max(120).default(30),
  INTERVIEW_QUESTIONS: z.coerce.number().int().min(3).max(10).default(5),
  INTERVIEW_IDLE_MINUTES: z.coerce.number().int().min(5).max(240).default(30),
  // 0 = never submit automatically (evidence mode). A number 1-10 turns the old Step 8 rule back on.
  AUTO_SUBMIT_AFTER_VIOLATIONS: z.coerce.number().int().min(0).max(10).default(0),
  MAX_EVIDENCE_PER_INTERVIEW: z.coerce.number().int().min(0).max(200).default(60),
  EVIDENCE_RETENTION_DAYS: z.coerce.number().int().min(1).max(365).default(30),
  SHUFFLE_MCQ_OPTIONS: z.enum(["true", "false"]).default("true").transform((v) => v === "true"),
  INTEGRITY_REVIEW_POINTS: z.coerce.number().int().min(1).max(50).default(2),
  INTEGRITY_HIGH_POINTS: z.coerce.number().int().min(2).max(100).default(6),
  STORAGE_DRIVER: z.enum(["local", "cloudinary"]).default("local"),
  UPLOADS_DIR: z.string().min(1).default("uploads"), // relative to backend/ (git-ignored)
  MAX_RECORDING_MB: z.coerce.number().int().min(1).max(1000).default(200), // per phase
  // Screen sharing (whole screen) is required before the multiple-choice round. Set false only for development.
  REQUIRE_SCREEN_SHARE: z.enum(["true", "false"]).default("true").transform((v) => v === "true"),
  MAX_RESUME_MB: z.coerce.number().int().min(1).max(20).default(5),
  MAX_RESUME_PAGES: z.coerce.number().int().min(1).max(30).default(10),
  RESUME_RETENTION_DAYS: z.coerce.number().int().min(1).max(730).default(90),
  REQUIRE_REFERENCE_PHOTO: z.enum(["true", "false"]).default("true").transform((v) => v === "true"),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error("Invalid environment configuration:");
  for (const i of parsed.error.issues) console.error(` - ${i.path.join(".")}: ${i.message}`);
  process.exit(1);
}
export const env = parsed.data;
