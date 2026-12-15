import mongoose from "mongoose";

const { Schema } = mongoose;

// One resume per candidate (a new upload replaces it). The PDF file itself is NOT kept, and neither is the full text:
// only a short summary (contact details removed), the detected skills and a few counts.
const resumeSchema = new Schema(
  {
    candidate: { type: Schema.Types.ObjectId, ref: "User", required: true, unique: true },
    fileName: { type: String, maxlength: 80 },
    pages: Number,
    chars: Number,
    summary: { type: String, maxlength: 1600 }, // what may be sent to the AI service
    skills: { type: [String], default: [] },
    uploadedAt: { type: Date, required: true },
  },
  { timestamps: true }
);
resumeSchema.index({ uploadedAt: 1 });

export const Resume = mongoose.models.Resume || mongoose.model("Resume", resumeSchema);
