// Loads MediaPipe's face tracker from a CDN when the interview starts. Nothing is installed or bundled, and no
// camera picture ever leaves the browser: the model runs on this computer.
// The version is pinned so that a new release cannot change how the interview behaves overnight.
export const MEDIAPIPE_VERSION = "1.2.2";
const CDN = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MEDIAPIPE_VERSION}`;
export const MODEL_URL = "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";
export const OBJECT_MODEL_URL = "https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/float16/1/efficientdet_lite0.tflite";
const LOAD_TIMEOUT_MS = 30000;

function withTimeout(promise, ms) {
  let timer;
  const limit = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("timeout")), ms);
  });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}

let visionLoading = null;
/** The MediaPipe library and its WebAssembly files, loaded once and shared by the face tracker and the object detector. */
function loadVision() {
  if (!visionLoading) {
    visionLoading = (async () => {
      const vision = await import(/* @vite-ignore */ `${CDN}/vision_bundle.mjs`);
      const fileset = await vision.FilesetResolver.forVisionTasks(`${CDN}/wasm`);
      return { vision, fileset };
    })().catch((e) => {
      visionLoading = null;
      throw e;
    });
  }
  return visionLoading;
}

async function load() {
  const { vision, fileset } = await loadVision();
  return vision.FaceLandmarker.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: MODEL_URL, delegate: "CPU" }, // one check every 2 seconds is easy for the CPU
    runningMode: "VIDEO",
    numFaces: 2, // two, so that a second person in view can be noticed
    outputFaceBlendshapes: true, // where the eyes point
    outputFacialTransformationMatrixes: true, // how the head is turned
  });
}

let loading = null;

/** Resolves to a face tracker, or rejects (for example when offline or blocked). Only loads once per page. */
export function getFaceLandmarker() {
  if (!loading) {
    loading = withTimeout(load(), LOAD_TIMEOUT_MS).catch((e) => {
      loading = null; // allow a later try
      throw e;
    });
  }
  return loading;
}

/** A new object detector. labels = undefined asks for every label (the diagnostics page wants to see everything). */
export function createObjectDetector({ labels, scoreThreshold = 0.25, maxResults = 10 } = {}) {
  return withTimeout(
    (async () => {
      const { vision, fileset } = await loadVision();
      return vision.ObjectDetector.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: OBJECT_MODEL_URL, delegate: "CPU" },
        runningMode: "VIDEO",
        scoreThreshold, // lower than our own limits (utils/objects.js), which decide per kind
        maxResults,
        ...(labels && { categoryAllowlist: labels }),
      });
    })(),
    LOAD_TIMEOUT_MS
  );
}

let objectLoading = null;

/** Resolves to an object detector (phone, laptop, book, person), or rejects. Only loads once per page. */
export function getObjectDetector(labels) {
  if (!objectLoading) {
    objectLoading = createObjectDetector({ labels, scoreThreshold: 0.25 }).catch((e) => {
      objectLoading = null;
      throw e;
    });
  }
  return objectLoading;
}
