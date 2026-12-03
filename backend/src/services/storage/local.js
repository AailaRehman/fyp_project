import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomBytes } from "node:crypto";

const KEY = /^[a-z0-9][a-z0-9_.\-/]*$/i;

/** Files on the local disk. Keys look like "interviews/<id>/reference.jpg". Nothing here is served by a web server:
    every download goes through an authorised endpoint. */
export function createLocalStorage(root) {
  const base = path.resolve(root);
  const resolve = (key) => {
    if (typeof key !== "string" || !KEY.test(key) || key.includes("..") || key.includes("//")) throw new Error("bad_storage_key");
    const full = path.resolve(base, key);
    if (!full.startsWith(base + path.sep)) throw new Error("bad_storage_key");
    return full;
  };
  return {
    driver: "local",
    async put(key, buffer) {
      const full = resolve(key);
      await mkdir(path.dirname(full), { recursive: true });
      const tmp = `${full}.${randomBytes(6).toString("hex")}.tmp`;
      await writeFile(tmp, buffer);
      await rename(tmp, full); // a half-written file is never visible under its real name
    },
    async get(key) {
      try {
        return await readFile(resolve(key));
      } catch (e) {
        if (e.code === "ENOENT") return null;
        throw e;
      }
    },
    async delete(key) {
      await rm(resolve(key), { force: true });
    },
    /** Removes everything under a prefix such as "interviews/<id>/". */
    async deletePrefix(prefix) {
      if (!prefix.endsWith("/")) throw new Error("bad_storage_key");
      await rm(resolve(prefix.slice(0, -1)), { recursive: true, force: true });
    },
  };
}
