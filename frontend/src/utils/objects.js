/* Object check (Step 9C): is a phone, a laptop, a book or a second person in view of the camera?
   MediaPipe's ObjectDetector (EfficientDet-Lite0, COCO labels) runs in the browser every few seconds. This file only turns
   its answers into events, so it can be tested without a model. Detectors make mistakes: a phone-shaped object, a shelf of
   books behind the candidate, a poster of a person. An event needs two checks in a row, and it is only a note for a person
   to look at. The numbers in OBJECT_CONFIG are untuned starting values. */

export const OBJECT_CONFIG = Object.freeze({
  checkMs: 2000, // one look every 2 seconds
  confirmChecks: 2, // this many looks in a row before it is an event
  cooldownMs: 20000, // after an event the same kind is held back this long
  // Low on purpose: the small model (EfficientDet-Lite0) gives modest scores to small or partly visible things. A wrong
  // alarm is only a note for a person with a picture; a missed phone is worse. Use the diagnostics page to see real scores.
  minScore: Object.freeze({ phone: 0.35, person: 0.45, laptop: 0.45, book: 0.5 }),
  personMinArea: 0.01, // a person must cover at least this share of the picture (tiny figures far behind are ignored)
});

export const COCO_KIND = Object.freeze({ "cell phone": "phone", person: "person", laptop: "laptop", book: "book" });
export const EVENT_OF = Object.freeze({ phone: "phone_visible", person: "second_person_visible", laptop: "laptop_visible", book: "book_visible" });
export const COCO_LABELS = Object.keys(COCO_KIND); // the only labels asked for

/** Counts what is in one picture. result = MediaPipe's { detections: [{ categories: [{ categoryName, score }], boundingBox }] }. */
export function summarizeDetections(result, width, height, cfg = OBJECT_CONFIG) {
  const out = { phone: 0, person: 0, laptop: 0, book: 0 };
  const area = width > 0 && height > 0 ? width * height : 0;
  for (const d of result?.detections ?? []) {
    const top = [...(d.categories ?? [])].sort((a, b) => b.score - a.score)[0];
    const kind = top && COCO_KIND[top.categoryName];
    if (!kind || !(top.score >= cfg.minScore[kind])) continue;
    if (kind === "person") {
      const b = d.boundingBox;
      if (area > 0 && b && (b.width * b.height) / area < cfg.personMinArea) continue;
    }
    out[kind] += 1;
  }
  return out;
}

/** What each kind needs to count as "present": a phone, laptop or book once; a SECOND person means two people. */
export const present = (s) => ({ phone: s.phone >= 1, person: s.person >= 2, laptop: s.laptop >= 1, book: s.book >= 1 });

export class ObjectMonitor {
  constructor(cfg = OBJECT_CONFIG) {
    this.cfg = cfg;
    this.streak = { phone: 0, person: 0, laptop: 0, book: 0 };
    this.first = {};
    this.announced = {};
    this.lastEvent = {};
    this.stats = { checks: 0, failed: 0 };
    this.onConfirm = null; // ({ type, startedAt, at }) once per spell, at the look that makes it an event
  }

  /** A round has just started. Whatever is already in view counts from now: it is announced again at the next look (it may have
      been announced while nobody was being interviewed yet, which is not recorded). */
  rearm(t) {
    for (const kind of Object.keys(this.streak)) {
      this.announced[kind] = false;
      delete this.lastEvent[kind];
      if (this.streak[kind] > 0) this.first[kind] = t;
    }
  }

  /** summary = result of summarizeDetections, or null when this look failed (model error). A failed look says nothing either way. */
  ingest(summary, t) {
    if (!summary) {
      this.stats.failed += 1;
      return;
    }
    this.stats.checks += 1;
    const now = present(summary);
    for (const kind of Object.keys(this.streak)) {
      if (!now[kind]) {
        this.streak[kind] = 0;
        this.announced[kind] = false;
        continue;
      }
      if (this.streak[kind] === 0) this.first[kind] = t;
      this.streak[kind] += 1;
      if (this.streak[kind] >= this.cfg.confirmChecks && !this.announced[kind]) {
        this.announced[kind] = true;
        const last = this.lastEvent[kind];
        if (last === undefined || t - last >= this.cfg.cooldownMs) {
          this.lastEvent[kind] = t;
          this.onConfirm?.({ type: EVENT_OF[kind], startedAt: this.first[kind], at: t });
        }
      }
    }
  }
}
