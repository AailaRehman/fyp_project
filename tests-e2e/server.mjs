// Backend for browser tests: the real Express app with in-memory fakes (no MongoDB) and files in a temp folder.
// Run: E2E_UPLOADS=/tmp/e2e-uploads node tests-e2e/server.mjs
process.env.JWT_SECRET = "x".repeat(40);
process.env.MONGO_URI = "mongodb://localhost/e2e";
process.env.AI_SERVICE_URL = "http://127.0.0.1:8000";
process.env.CLIENT_URL = process.env.E2E_CLIENT_URL || "http://localhost:4173";
const { createApp } = await import("../backend/src/app.js");
const { makeFakeUser, makeFakeInterview, makeFakeRecording, makeFakeResume, makeFakeAi } = await import("../backend/testing/fakes.js");
const { createStorage } = await import("../backend/src/services/storage/index.js");

import express from "../backend/node_modules/express/index.js";
const interviews = makeFakeInterview();
const inner = createApp({
  userModel: makeFakeUser(),
  interviewModel: interviews,
  recordingModel: makeFakeRecording(),
  resumeModel: makeFakeResume(),
  aiClient: makeFakeAi(),
  storage: createStorage({ driver: "local", dir: process.env.E2E_UPLOADS || "/tmp/e2e-uploads" }),
  startLimit: 1000,
});
// Test-only: read a raw interview row (events, coverage) before it is finished. It exists only in this harness, never in the real server.
const app = express();
app.get("/__debug/interview/:id", (req, res) => {
  const row = interviews.rows.find((r) => String(r._id) === req.params.id);
  res.status(row ? 200 : 404).json(row ?? {});
});
app.use(inner);
app.listen(Number(process.env.E2E_PORT || 5000), () => console.log("e2e backend ready"));
