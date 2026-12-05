/* Sending recorded video to the server (Step 9A, part 1D). Pure logic, no browser objects, so every retry rule can be
   tested. Chunks leave one at a time, in order. A chunk that fails for a reason that may pass (network, busy server)
   is sent again; one that the server refuses for good is dropped and counted. Nothing waits forever. */

/** Is it worth sending the same chunk again? err is an ApiError: { status, body }. */
export function isRetryable(err) {
  if (!err || err.status === undefined) return false; // a bug in our own code (for example no crypto): retrying cannot help
  const code = err.body?.error;
  if (err.status === 0 || err.status === 408 || err.status === 429 || err.status >= 500) return true;
  if (err.status === 409) return code === "conflict"; // two saves clashed; "chunk_conflict" and "recording_closed" are final
  if (err.status === 400) return code === "checksum_mismatch"; // damaged on the way
  return false;
}

/** MediaRecorder formats to try, best first. Returns the first one the browser supports, or null. */
export const MIME_CANDIDATES = ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"];
export const pickMime = (isSupported) => MIME_CANDIDATES.find((m) => { try { return isSupported(m); } catch { return false; } }) ?? null;

export async function sha256Hex(arrayBuffer) {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", arrayBuffer);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Runs fn again after a delay while it fails with a retryable error. Gives up after delays.length retries. */
export async function retryWithBackoff(fn, { delays = [1500, 3000, 6000], sleep = (ms) => new Promise((r) => setTimeout(r, ms)), retryable = isRetryable } = {}) {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= delays.length || !retryable(e)) throw e;
      await sleep(delays[i]);
    }
  }
}

export function createUploadQueue({
  send, // async (seq, blob) => void, throws an ApiError on failure
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  maxBuffered = 40, // about 10 MB of video: more than that and the oldest waiting chunk is dropped
  delays = [1000, 2000, 4000, 8000, 15000],
  closedTries = 3, // after drain() starts, each chunk gets only this many tries
  onChange = () => {},
}) {
  const items = [];
  let running = false;
  let closed = false;
  const stats = { sent: 0, failed: 0, dropped: 0, retries: 0 };
  let waiters = [];

  const view = () => ({ ...stats, pending: items.length });
  const change = () => onChange(view());
  const settle = () => {
    if (items.length === 0) {
      waiters.forEach((w) => w());
      waiters = [];
    }
  };

  async function run() {
    if (running) return;
    running = true;
    try {
      while (items.length) {
        const it = items[0];
        try {
          await send(it.seq, it.blob);
          items.shift();
          stats.sent += 1;
          change();
        } catch (e) {
          it.tries += 1;
          if (!isRetryable(e) || (closed && it.tries >= closedTries)) {
            items.shift();
            stats.failed += 1;
            change();
            continue;
          }
          stats.retries += 1;
          change();
          await sleep(delays[Math.min(it.tries - 1, delays.length - 1)]);
        }
      }
    } finally {
      running = false;
      settle();
    }
  }

  return {
    push(seq, blob) {
      items.push({ seq, blob, tries: 0 });
      while (items.length > maxBuffered) {
        items.splice(running ? 1 : 0, 1); // never the one being sent right now
        stats.dropped += 1;
      }
      change();
      run();
    },
    /** No more chunks will come. Waits until everything is sent or given up, but at most timeoutMs. Returns true if the queue is empty. */
    async drain(timeoutMs = 20000) {
      closed = true;
      run();
      if (items.length === 0) return true;
      let timer;
      const empty = new Promise((resolve) => waiters.push(() => resolve(true)));
      const late = new Promise((resolve) => { timer = setTimeout(() => resolve(false), timeoutMs); });
      const done = await Promise.race([empty, late]);
      clearTimeout(timer);
      return done;
    },
    stats: view,
  };
}
