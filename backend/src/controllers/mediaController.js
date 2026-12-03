/* Stored files of an interview (Step 9A, part 1B): reference photo, evidence pictures, recorded video.
   Rules: only the owner uploads; every download goes through an authorised endpoint (login token, or a short link
   token for <img>/<video>); files are checked by signature, size and checksum; nothing is ever a public URL. */
import { isValidObjectId } from "mongoose";
import { z } from "zod";
import { IN_PROGRESS, isBegun } from "../services/mcq.js";
import { canViewFiles } from "../services/access.js";
import { FILE_TOKEN_SECONDS, signFileToken } from "../services/fileToken.js";
import {
  EVIDENCE_KINDS, MAX_CHUNKS, MAX_CHUNK_BYTES, MAX_RECORDING_HOURS, PHASES,
  chunkKey, evidenceKey, isJpeg, isSha256, isWebmStart, missingChunks, normalizeMime, parseRange, referenceKey, sha256Hex,
} from "../services/media.js";
import { MAX_EVENTS } from "../services/integrity.js";

export const EVIDENCE_WINDOW_MS = 5 * 60 * 1000; // a picture may be attached to an event for 5 minutes after it

const finishSchema = z.object({
  chunkCount: z.number().int().min(1).max(MAX_CHUNKS),
  durationMs: z.number().int().min(0).max(MAX_RECORDING_HOURS * 3600 * 1000),
});

export function makeMediaController({ Interview, Recording, storage, now = () => new Date(), maxRecordingBytes = 200 * 1024 * 1024 }) {
  const fail = (res, status, error, extra = {}) => res.status(status).json({ error, ...extra });

  async function save(doc, res) {
    try {
      await doc.save();
      return true;
    } catch (e) {
      if (e?.name === "VersionError" || e?.code === 11000) {
        fail(res, 409, "conflict"); // another request changed it at the same moment: the browser retries
        return false;
      }
      throw e;
    }
  }

  async function loadInterview(req, res) {
    const { id } = req.params;
    const doc = isValidObjectId(id) ? await Interview.findOne({ _id: id }) : null;
    if (!doc || !canViewFiles(req.auth, doc)) {
      fail(res, 404, "not_found"); // someone else's interview looks the same as one that does not exist
      return null;
    }
    return doc;
  }

  const body = (req, res) => {
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      fail(res, 400, "empty_body");
      return null;
    }
    return req.body;
  };
  const phaseOf = (req, res) => {
    if (!PHASES.includes(req.params.phase)) {
      fail(res, 400, "bad_phase");
      return null;
    }
    return req.params.phase;
  };
  const intParam = (v, min, max) => (/^\d{1,6}$/.test(String(v)) && Number(v) >= min && Number(v) <= max ? Number(v) : null);

  function send(res, buffer, type, status = 200, extra = {}) {
    res.status(status).set({
      "Content-Type": type,
      "Content-Length": String(buffer.length),
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Disposition": "inline",
      "Cross-Origin-Resource-Policy": "cross-origin", // the page on another port may show it, but only with a valid token
      ...extra,
    });
    res.end(buffer);
  }

  return {
    // ---------- link token for <img> and <video> ----------
    async fileToken(req, res) {
      const doc = await loadInterview(req, res);
      if (!doc) return;
      res.json({ token: signFileToken({ userId: req.auth.userId, interviewId: doc._id, role: req.auth.role }), expiresInSeconds: FILE_TOKEN_SECONDS });
    },

    // ---------- reference photo (ready screen only) ----------
    async putReference(req, res) {
      const doc = await loadInterview(req, res);
      if (!doc) return;
      const buf = body(req, res);
      if (!buf) return;
      if (doc.purgedAt) return fail(res, 410, "purged");
      if (doc.status !== IN_PROGRESS) return fail(res, 409, "not_in_progress");
      if (isBegun(doc)) return fail(res, 409, "already_started"); // the photo is taken BEFORE the clock starts
      if (!isJpeg(buf)) return fail(res, 400, "invalid_image");
      const key = referenceKey(doc._id);
      await storage.put(key, buf);
      doc.referencePhoto = { key, at: now(), bytes: buf.length };
      if (!(await save(doc, res))) return;
      res.json({ ok: true, bytes: buf.length });
    },

    async getReference(req, res) {
      const doc = await loadInterview(req, res);
      if (!doc) return;
      const file = doc.referencePhoto?.key ? await storage.get(doc.referencePhoto.key) : null;
      if (!file) return fail(res, 404, "not_found");
      send(res, file, "image/jpeg");
    },

    // ---------- evidence pictures ----------
    async putEvidence(req, res) {
      const seq = intParam(req.params.seq, 1, MAX_EVENTS);
      const kind = req.params.kind;
      if (seq === null || !EVIDENCE_KINDS.includes(kind)) return fail(res, 400, "bad_request");
      const doc = await loadInterview(req, res);
      if (!doc) return;
      const buf = body(req, res);
      if (!buf) return;
      if (doc.purgedAt) return fail(res, 410, "purged");
      const event = Array.from(doc.events ?? []).find((e) => e.seq === seq);
      if (!event) return fail(res, 404, "event_not_found");
      if (!event.evidenceAllowed) return fail(res, 409, "evidence_not_allowed", { note: event.evidenceNote ?? null }); // rate limit or cap
      if (kind === "screen" && !doc.consent?.choices?.screenCapture) return fail(res, 403, "screen_capture_not_consented");
      if (now().getTime() - new Date(event.at).getTime() > EVIDENCE_WINDOW_MS) return fail(res, 409, "too_late");
      if (!isJpeg(buf)) return fail(res, 400, "invalid_image");
      const existingKey = event.evidence?.[kind];
      if (existingKey) {
        const existing = await storage.get(existingKey);
        if (existing && existing.equals(buf)) return res.json({ ok: true, duplicate: true }); // a retry after a lost reply
        return fail(res, 409, "already_attached"); // evidence is never replaced
      }
      const key = evidenceKey(doc._id, seq, kind);
      await storage.put(key, buf);
      event.evidence[kind] = key;
      if (!(await save(doc, res))) return;
      res.json({ ok: true, bytes: buf.length });
    },

    async getEvidence(req, res) {
      const seq = intParam(req.params.seq, 1, MAX_EVENTS);
      const kind = req.params.kind;
      if (seq === null || !EVIDENCE_KINDS.includes(kind)) return fail(res, 400, "bad_request");
      const doc = await loadInterview(req, res);
      if (!doc) return;
      const key = Array.from(doc.events ?? []).find((e) => e.seq === seq)?.evidence?.[kind];
      const file = key ? await storage.get(key) : null;
      if (!file) return fail(res, 404, "not_found");
      send(res, file, "image/jpeg");
    },

    // ---------- recorded video, in chunks ----------
    async putChunk(req, res) {
      const phase = phaseOf(req, res);
      if (!phase) return;
      const seq = intParam(req.params.seq, 0, MAX_CHUNKS - 1);
      if (seq === null) return fail(res, 400, "bad_request");
      const doc = await loadInterview(req, res);
      if (!doc) return;
      const buf = body(req, res);
      if (!buf) return;
      if (doc.purgedAt) return fail(res, 410, "purged");
      if (phase === "mcq" ? !isBegun(doc) : !doc.voice?.startedAt) return fail(res, 409, "phase_not_started");
      const mime = normalizeMime(req.get("x-recording-mime"));
      if (!mime) return fail(res, 400, "invalid_mime");
      const sha = String(req.get("x-chunk-sha256") ?? "").toLowerCase();
      if (!isSha256(sha)) return fail(res, 400, "checksum_required");
      if (buf.length > MAX_CHUNK_BYTES) return fail(res, 413, "payload_too_large");
      if (sha256Hex(buf) !== sha) return fail(res, 400, "checksum_mismatch"); // damaged on the way: the browser sends it again
      if (seq === 0 && !isWebmStart(buf)) return fail(res, 400, "not_webm");

      const t = now();
      let rec = await Recording.findOne({ interview: doc._id, phase });
      if (rec) {
        if (rec.purged) return fail(res, 410, "purged");
        if (rec.status === "complete") return fail(res, 409, "recording_closed");
        if (rec.mime !== mime) return fail(res, 400, "mime_changed");
        if (t.getTime() - new Date(rec.startedAt).getTime() > MAX_RECORDING_HOURS * 3600 * 1000) return fail(res, 409, "recording_too_long");
        const dup = rec.chunks.find((c) => c.seq === seq);
        if (dup) return dup.sha256 === sha ? res.json({ ok: true, duplicate: true, received: rec.chunks.length }) : fail(res, 409, "chunk_conflict");
        if (rec.chunks.length >= MAX_CHUNKS || rec.bytes + buf.length > maxRecordingBytes) return fail(res, 413, "recording_too_large");
      } else if (buf.length > maxRecordingBytes) {
        return fail(res, 413, "recording_too_large");
      }

      await storage.put(chunkKey(doc._id, phase, seq), buf);
      const meta = { seq, bytes: buf.length, sha256: sha, at: t };
      try {
        if (!rec) {
          rec = await Recording.create({ interview: doc._id, candidate: doc.candidate, phase, mime, startedAt: t, status: "recording", chunks: [meta], bytes: buf.length });
        } else {
          rec.chunks.push(meta);
          rec.bytes += buf.length;
          await rec.save();
        }
      } catch (e) {
        if (e?.name === "VersionError" || e?.code === 11000) return fail(res, 409, "conflict");
        throw e;
      }
      res.json({ ok: true, seq, received: rec.chunks.length, bytes: rec.bytes });
    },

    // The browser says it has stopped and how many chunks it made: the server flags every missing one.
    async finishRecording(req, res) {
      const phase = phaseOf(req, res);
      if (!phase) return;
      const p = finishSchema.safeParse(req.body);
      if (!p.success) return fail(res, 400, "invalid_input");
      const doc = await loadInterview(req, res);
      if (!doc) return;
      const rec = await Recording.findOne({ interview: doc._id, phase });
      if (!rec) return fail(res, 404, "no_recording");
      if (rec.purged) return fail(res, 410, "purged");
      const seqs = rec.chunks.map((c) => c.seq);
      if (Math.max(...seqs) >= p.data.chunkCount) return fail(res, 400, "chunk_count_too_small");
      const missing = missingChunks(seqs, p.data.chunkCount);
      rec.expectedChunks = p.data.chunkCount;
      rec.gaps = missing;
      rec.durationMs = p.data.durationMs;
      rec.finishedAt = now();
      rec.status = missing.length ? "incomplete" : "complete"; // incomplete may still receive the missing chunks and be finished again
      try {
        await rec.save();
      } catch (e) {
        if (e?.name === "VersionError") return fail(res, 409, "conflict");
        throw e;
      }
      res.json({ status: rec.status, received: rec.chunks.length, missing });
    },

    async recordingInfo(req, res) {
      const phase = phaseOf(req, res);
      if (!phase) return;
      const doc = await loadInterview(req, res);
      if (!doc) return;
      const rec = await Recording.findOne({ interview: doc._id, phase });
      if (!rec) return res.json({ exists: false });
      res.json({
        exists: true, status: rec.status, mime: rec.mime, purged: !!rec.purged, startedAt: rec.startedAt, finishedAt: rec.finishedAt,
        chunks: rec.chunks.length, bytes: rec.bytes, expectedChunks: rec.expectedChunks, gaps: Array.from(rec.gaps ?? []), durationMs: rec.durationMs,
      });
    },

    // Plays the chunks back as one file. Supports Range so the player can start before everything is downloaded.
    async video(req, res) {
      const phase = phaseOf(req, res);
      if (!phase) return;
      const doc = await loadInterview(req, res);
      if (!doc) return;
      const rec = await Recording.findOne({ interview: doc._id, phase });
      const chunks = rec && !rec.purged ? [...rec.chunks].sort((a, b) => a.seq - b.seq) : [];
      if (!chunks.length) return fail(res, 404, "not_found");
      const total = chunks.reduce((s, c) => s + c.bytes, 0);
      const range = parseRange(req.get("range"), total);
      if (range === "unsatisfiable") return res.status(416).set("Content-Range", `bytes */${total}`).end();
      const { start, end } = range ?? { start: 0, end: total - 1 };
      res.status(range ? 206 : 200).set({
        "Content-Type": rec.mime.split(";")[0], // "video/webm"
        "Content-Length": String(end - start + 1),
        "Accept-Ranges": "bytes",
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "Cross-Origin-Resource-Policy": "cross-origin",
        ...(range && { "Content-Range": `bytes ${start}-${end}/${total}` }),
      });
      let offset = 0;
      for (const c of chunks) {
        const cStart = offset;
        const cEnd = offset + c.bytes - 1;
        offset += c.bytes;
        if (cEnd < start) continue;
        if (cStart > end) break;
        const file = await storage.get(chunkKey(doc._id, phase, c.seq));
        if (!file || file.length !== c.bytes) return res.destroy(); // a missing file: cut the stream rather than send a lie
        res.write(file.subarray(Math.max(0, start - cStart), Math.min(c.bytes, end - cStart + 1)));
      }
      res.end();
    },
  };
}
