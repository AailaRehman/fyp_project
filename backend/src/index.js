import { env } from "./config/env.js";
import { connectDB } from "./config/db.js";
import { createApp } from "./app.js";
import { Interview } from "./models/Interview.js";
import { Recording } from "./models/Recording.js";
import { Resume } from "./models/Resume.js";
import { createStorage } from "./services/storage/index.js";
import { startPurgeSchedule } from "./jobs/purge.js";

try {
  await connectDB();
} catch (e) {
  console.error("Could not connect to MongoDB:", e.message);
  console.error("Is it running? Try: docker compose up -d");
  process.exit(1);
}
const storage = createStorage({ driver: env.STORAGE_DRIVER, dir: env.UPLOADS_DIR });
createApp({ storage }).listen(env.PORT, () => console.log(`Server on http://localhost:${env.PORT}`));
startPurgeSchedule({ Interview, Recording, Resume, storage, days: env.EVIDENCE_RETENTION_DAYS, resumeDays: env.RESUME_RETENTION_DAYS }); // once at start, then daily
