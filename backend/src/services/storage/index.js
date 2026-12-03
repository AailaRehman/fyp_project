import path from "node:path";
import { fileURLToPath } from "node:url";
import { createLocalStorage } from "./local.js";

const backendDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

/** The only place that knows which driver is used. Step 15 adds "cloudinary" with the same five functions
    (put, get, delete, deletePrefix, driver). */
export function createStorage({ driver = "local", dir = "uploads" } = {}) {
  if (driver === "local") return createLocalStorage(path.isAbsolute(dir) ? dir : path.join(backendDir, dir));
  throw new Error(`Storage driver "${driver}" is not available yet (planned for Step 15)`);
}
