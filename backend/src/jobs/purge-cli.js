import mongoose from "mongoose";
import { env } from "../config/env.js";
import { connectDB } from "../config/db.js";
import { Interview } from "../models/Interview.js";
import { Recording } from "../models/Recording.js";
import { createStorage } from "../services/storage/index.js";
import { purgeExpired } from "./purge.js";

await connectDB();
const result = await purgeExpired({ Interview, Recording, storage: createStorage({ driver: env.STORAGE_DRIVER, dir: env.UPLOADS_DIR }), days: env.EVIDENCE_RETENTION_DAYS });
console.log(`Retention (${env.EVIDENCE_RETENTION_DAYS} days):`, result);
await mongoose.disconnect();
