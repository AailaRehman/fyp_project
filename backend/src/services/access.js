/* Who may open the stored files (snapshots, screen captures, video) of an interview.
   One function, so the rule lives in one place. Now: only the candidate who owns the interview.
   Steps 11 and 12 add: the recruiter who owns the session the interview belongs to. */
export function canViewFiles(auth, interview) {
  if (!auth || !interview) return false;
  if (auth.role === "candidate") return String(interview.candidate) === String(auth.userId);
  return false; // TODO Step 11/12: recruiter of the session
}
