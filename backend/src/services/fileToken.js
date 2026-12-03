/* Short-lived link tokens for <img> and <video>, which cannot send an Authorization header.
   A token is valid for ONE interview and ONE user, for a few minutes, and is signed with a different key than the
   login token, so one can never be used as the other. It is not a public URL: without the token the file is refused. */
import jwt from "jsonwebtoken";
import { env } from "../config/env.js";

export const FILE_TOKEN_SECONDS = 300;
const secret = () => `${env.JWT_SECRET}:file-access`;

export function signFileToken({ userId, interviewId, role = "candidate" }) {
  return jwt.sign({ sub: String(userId), iid: String(interviewId), role, purpose: "file" }, secret(), { expiresIn: FILE_TOKEN_SECONDS });
}

/** Returns { userId, interviewId, role } or null. */
export function verifyFileToken(token) {
  try {
    const p = jwt.verify(String(token), secret());
    return p.purpose === "file" ? { userId: p.sub, interviewId: p.iid, role: p.role } : null;
  } catch {
    return null;
  }
}
