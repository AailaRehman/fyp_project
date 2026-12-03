import mongoose from "mongoose";

const { Schema } = mongoose;

// One document per interview and phase. Kept apart from the Interview so that uploading video chunks
// never competes with saving answers (both would otherwise rewrite the same document).
const chunkSchema = new Schema(
  {
    seq: { type: Number, required: true },
    bytes: { type: Number, required: true },
    sha256: { type: String, required: true },
    at: { type: Date, required: true }, // server time the chunk arrived
  },
  { _id: false }
);

const recordingSchema = new Schema(
  {
    interview: { type: Schema.Types.ObjectId, ref: "Interview", required: true },
    candidate: { type: Schema.Types.ObjectId, ref: "User", required: true },
    phase: { type: String, enum: ["mcq", "voice"], required: true },
    mime: { type: String, required: true },
    startedAt: { type: Date, required: true }, // server time of the first chunk
    status: { type: String, enum: ["recording", "incomplete", "complete"], default: "recording" },
    chunks: { type: [chunkSchema], default: [] },
    bytes: { type: Number, default: 0 },
    expectedChunks: { type: Number, default: null },
    gaps: { type: [Number], default: [] }, // chunk numbers that never arrived (set when the browser says it is finished)
    durationMs: { type: Number, default: null }, // as claimed by the browser
    finishedAt: { type: Date, default: null },
    purged: { type: Boolean, default: false },
  },
  { timestamps: true }
);
recordingSchema.index({ interview: 1, phase: 1 }, { unique: true });

export const Recording = mongoose.models.Recording || mongoose.model("Recording", recordingSchema);
