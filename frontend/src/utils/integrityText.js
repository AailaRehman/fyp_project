/* Words shown to the candidate when something is recorded. Since Step 9A nothing ends the interview by default
   (limit 0), the text must not promise an automatic submission unless the server really has a limit. */
export const WHAT = {
  tab_switch: "You left the interview page.",
  window_blur: "The interview window lost focus.",
  copy: "Copying is not allowed.",
  cut: "Cutting is not allowed.",
  paste: "Pasting is not allowed.",
  context_menu: "Right-click is turned off during the interview.",
  screen_share_stopped: "Your screen sharing stopped.",
  looking_away: "You looked away from the screen.",
  no_face: "Your face was not in view of the camera.",
  multiple_faces: "More than one face was in view of the camera.",
  speech_detected: "Speech was heard. Speaking is not allowed during the multiple-choice round.",
  speech_mouth_closed: "Speech was heard while your own mouth was closed.",
  phone_visible: "A phone was seen in the camera picture.",
  second_person_visible: "A second person was seen in the camera picture.",
  laptop_visible: "A laptop was seen in the camera picture.",
  book_visible: "A book was seen in the camera picture.",
  camera_covered: "Your camera picture is dark or blocked, as if the lens is covered.",
  camera_frozen: "Your camera picture has stopped changing.",
  fullscreen_exit: "You left fullscreen. Please go back to fullscreen.",
  second_monitor: "A second screen is connected.",
  virtual_camera: "Your camera looks like virtual camera software.",
};

export const LABEL = {
  tab_switch: "left the page (switched tab or minimised)",
  window_blur: "switched to another window",
  copy: "tried to copy",
  cut: "tried to cut",
  paste: "tried to paste",
  context_menu: "used right-click",
  screen_share_stopped: "stopped sharing the screen",
  looking_away: "looked away from the screen",
  no_face: "was out of view of the camera",
  multiple_faces: "had more than one face in view",
  speech_detected: "was heard speaking during the multiple-choice round",
  speech_mouth_closed: "was heard speaking while their mouth was closed",
  phone_visible: "had a phone in view",
  second_person_visible: "had a second person in view",
  laptop_visible: "had a laptop in view",
  book_visible: "had a book in view",
  camera_covered: "had a covered or blocked camera",
  camera_frozen: "had a frozen camera picture",
  fullscreen_exit: "left fullscreen",
  second_monitor: "had a second screen connected",
  virtual_camera: "used what looks like virtual camera software",
};

/** limit 0 = evidence mode: recorded, shown in the results, nothing ends the interview. */
export function noticeText(n, limit) {
  const l = n.limit ?? limit;
  const text = WHAT[n.type] ?? "Something was noticed.";
  if (n.type === "context_menu") return `${text} This is recorded but does not count as a warning.`;
  // Not counted (gaze and screen events) or no limit at all: a picture is kept and it is shown in the results.
  if (!l || n.counted === false) return `${text} This is recorded with a picture and shown in your results. Nothing is rejected automatically.`;
  const which = n.count ? ` Warning ${n.count} of ${l}.` : " This is recorded.";
  return `${text}${which} After ${l} warnings your interview is submitted automatically.`;
}

export const strikesText = (count, limit) => (limit ? `Warnings used: ${count} of ${limit}` : `Recorded so far: ${count}`);

/** The rule sentence on the ready screen. */
export function ruleText(limit) {
  return limit
    ? `Switching to another tab or window, copying, cutting and pasting are recorded as warnings. After ${limit} warnings the interview is submitted automatically and ends with a verdict of Reject.`
    : "Switching to another tab or window, copying, cutting and pasting are recorded with a picture and shown in your results. Nothing is rejected automatically.";
}
