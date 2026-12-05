import { SCREENSHOT, SNAPSHOT, fitSize } from "./capture.js";

/* Takes one picture from a camera or screen track and returns it as a JPEG Blob.
   Prefers ImageCapture.grabFrame(), which also works while the tab is hidden (a screenshot taken at the moment of
   a tab switch needs that). Falls back to drawing a frame of a hidden <video> onto a canvas. */
async function frameFromTrack(track) {
  if (typeof ImageCapture === "function") {
    try {
      const bitmap = await new ImageCapture(track).grabFrame();
      return { source: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close?.() };
    } catch {
      /* fall through to the video fallback */
    }
  }
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.srcObject = new MediaStream([track]);
  Object.assign(video.style, { position: "fixed", width: "1px", height: "1px", opacity: "0", pointerEvents: "none" });
  document.body.appendChild(video);
  const close = () => {
    video.srcObject = null;
    video.remove();
  };
  try {
    await video.play().catch(() => {});
    const ready = await new Promise((resolve) => {
      if (video.readyState >= 2 && video.videoWidth > 0) return resolve(true);
      const timer = setTimeout(() => resolve(false), 1500);
      video.addEventListener("loadeddata", () => { clearTimeout(timer); resolve(video.videoWidth > 0); }, { once: true });
    });
    if (!ready) throw new Error("no_frame");
    return { source: video, width: video.videoWidth, height: video.videoHeight, close };
  } catch (e) {
    close();
    throw e;
  }
}

export async function jpegFromTrack(track, { maxWidth, quality }) {
  if (!track || track.readyState !== "live") throw new Error("track_not_live");
  const frame = await frameFromTrack(track);
  try {
    const { width, height } = fitSize(frame.width, frame.height, maxWidth);
    if (!width) throw new Error("no_frame");
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    canvas.getContext("2d").drawImage(frame.source, 0, 0, width, height);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
    if (!blob) throw new Error("encode_failed");
    return blob;
  } finally {
    frame.close();
  }
}

export const snapshotFromStream = (stream, opts = SNAPSHOT) => jpegFromTrack(stream?.getVideoTracks()[0], opts);
export const screenshotFromStream = (stream, opts = SCREENSHOT) => jpegFromTrack(stream?.getVideoTracks()[0], opts);
