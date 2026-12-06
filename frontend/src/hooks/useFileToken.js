import { useEffect, useState } from "react";
import { api } from "../utils/api.js";

const REFRESH_MS = 4 * 60 * 1000; // the server's link token lasts 5 minutes

/** A short-lived token that lets <img> and <video> load this interview's files. Renewed before it expires. */
export function useFileToken(id) {
  const [token, setToken] = useState(null);
  useEffect(() => {
    let cancelled = false;
    const load = () => api(`/api/interview/${id}/files-token`).then((r) => !cancelled && setToken(r.token)).catch(() => {});
    load();
    const timer = setInterval(load, REFRESH_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [id]);
  return token;
}
