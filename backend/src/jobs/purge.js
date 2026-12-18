/* Retention (Step 9A, part 1B): files older than EVIDENCE_RETENTION_DAYS are deleted. The events themselves
   (type, time, question, severity) stay, so the report still shows WHAT happened; only the pictures, the
   reference photo and the video are removed. */
import { interviewPrefix } from "../services/media.js";

const DAY_MS = 24 * 3600 * 1000;

/** Returns { purged, failed }. One broken interview never stops the others. */
export async function purgeExpired({ Interview, Recording, Resume = null, storage, now = new Date(), days, resumeDays = 90 }) {
  const cutoff = new Date(now.getTime() - days * DAY_MS);
  const old = await Interview.find({ createdAt: { $lt: cutoff }, purgedAt: null });
  let purged = 0;
  let failed = 0;
  for (const doc of old) {
    try {
      await storage.deletePrefix(interviewPrefix(doc._id));
      for (const e of Array.from(doc.events ?? [])) {
        if (e.evidence?.snapshot || e.evidence?.screen) e.evidenceNote = "purged";
        e.evidence = { snapshot: null, screen: null };
      }
      doc.referencePhoto = null;
      doc.purgedAt = now;
      await doc.save();
      for (const rec of await Recording.find({ interview: doc._id })) {
        rec.chunks = [];
        rec.bytes = 0;
        rec.purged = true;
        await rec.save();
      }
      purged += 1;
    } catch (e) {
      failed += 1;
      console.error("purge failed for", String(doc._id), e.message);
    }
  }
  // Resumes are personal data too: a resume that has not been uploaded again for resumeDays is deleted.
  let resumesDeleted = 0;
  if (Resume) {
    const r = await Resume.deleteMany({ uploadedAt: { $lt: new Date(now.getTime() - resumeDays * DAY_MS) } });
    resumesDeleted = r?.deletedCount ?? 0;
  }
  return { purged, failed, resumesDeleted };
}

/** Runs the purge now and then every `everyHours`. The timer does not keep the process alive. */
export function startPurgeSchedule(deps, { everyHours = 24 } = {}) {
  const run = () => purgeExpired({ ...deps, now: new Date() }).then((r) => r.purged && console.log(`Retention: removed files of ${r.purged} interview(s)`)).catch((e) => console.error("Retention job error:", e.message));
  run();
  const timer = setInterval(run, everyHours * 3600 * 1000);
  timer.unref();
  return timer;
}
