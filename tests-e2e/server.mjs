// Backend for browser tests: the real Express app with in-memory fakes (no MongoDB) and files in a temp folder.
// Run: E2E_UPLOADS=/tmp/e2e-uploads node tests-e2e/server.mjs
process.env.JWT_SECRET = "x".repeat(40);
process.env.MONGO_URI = "mongodb://localhost/e2e";
process.env.AI_SERVICE_URL = "http://127.0.0.1:8000";
process.env.CLIENT_URL = process.env.E2E_CLIENT_URL || "http://localhost:4173";
const { createApp } = await import("../backend/src/app.js");
const { makeFakeUser, makeFakeInterview, makeFakeRecording, makeFakeAi } = await import("../backend/testing/fakes.js");
const { createStorage } = await import("../backend/src/services/storage/index.js");

const app = createApp({
  userModel: makeFakeUser(),
  interviewModel: makeFakeInterview(),
  recordingModel: makeFakeRecording(),
  aiClient: makeFakeAi(),
  storage: createStorage({ driver: "local", dir: process.env.E2E_UPLOADS || "/tmp/e2e-uploads" }),
  startLimit: 1000,
});
app.listen(Number(process.env.E2E_PORT || 5000), () => console.log("e2e backend ready"));
