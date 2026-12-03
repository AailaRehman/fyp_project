/* Checks for uploaded files (Step 9A, part 1B). Pure functions. Files are never decoded on the server, so the
   checks look at the file signature (magic bytes), the size and the checksum. A wrong extension or Content-Type
   header proves nothing, which is why they are not used. */
import { createHash } from "node:crypto";

export const MAX_IMAGE_BYTES = 1024 * 1024; // a 640x480 snapshot is ~60 KB, a screen capture ~300 KB
export const MAX_CHUNK_BYTES = 2 * 1024 * 1024; // 5 s of 400 kbps video is ~250 KB
export const MAX_CHUNKS = 3000; // 5 s each = more than 4 hours
export const MAX_RECORDING_HOURS = 3;
export const EVIDENCE_KINDS = ["snapshot", "screen"];
export const PHASES = ["mcq", "voice"];

export const sha256Hex = (buf) => createHash("sha256").update(buf).digest("hex");

/** JPEG: starts with FF D8 FF and ends with FF D9. */
export function isJpeg(buf) {
  return Buffer.isBuffer(buf) && buf.length >= 128 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff && buf[buf.length - 2] === 0xff && buf[buf.length - 1] === 0xd9;
}

/** The first chunk of a WebM recording starts with the EBML header 1A 45 DF A3. Later chunks are raw clusters. */
export function isWebmStart(buf) {
  return Buffer.isBuffer(buf) && buf.length >= 16 && buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3;
}

/** Only WebM is accepted (that is what MediaRecorder gives in Chrome). The codec part is just a label. */
export function normalizeMime(value) {
  const v = String(value ?? "").trim().toLowerCase().replace(/\s+/g, "");
  return /^video\/webm(;codecs=[a-z0-9.,]{1,40})?$/.test(v) ? v : null;
}

export const isSha256 = (v) => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);

export const evidenceKey = (interviewId, seq, kind) => `interviews/${interviewId}/evidence/${seq}-${kind}.jpg`;
export const referenceKey = (interviewId) => `interviews/${interviewId}/reference.jpg`;
export const chunkKey = (interviewId, phase, seq) => `interviews/${interviewId}/video/${phase}/${String(seq).padStart(5, "0")}.chunk`;
export const interviewPrefix = (interviewId) => `interviews/${interviewId}/`;

/** Which chunk numbers from 0 to count-1 never arrived. */
export function missingChunks(receivedSeqs, count) {
  const have = new Set(receivedSeqs);
  const out = [];
  for (let i = 0; i < count; i++) if (!have.has(i)) out.push(i);
  return out;
}

/** Turns a Range header ("bytes=0-99") into numbers, or null when it is absent or unusable. */
export function parseRange(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header ?? ""));
  if (!m || (m[1] === "" && m[2] === "") || size <= 0) return null;
  let start;
  let end;
  if (m[1] === "") {
    const n = Number(m[2]); // the last n bytes
    start = Math.max(0, size - n);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  return start <= end && start < size ? { start, end } : "unsatisfiable";
}
