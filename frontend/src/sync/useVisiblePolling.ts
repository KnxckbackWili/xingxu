import { useEffect, useRef } from "react";

/** Poll small shared lists without remounting their editors or clearing drafts. */
export function useVisiblePolling(refresh: () => unknown, key = "") {
  const latest = useRef(refresh);
  latest.current = refresh;
  useEffect(() => {
    const poll = () => {
      if (!document.hidden && navigator.onLine) void latest.current();
    };
    void latest.current();
    const timer = window.setInterval(poll, 4000);
    document.addEventListener("visibilitychange", poll);
    window.addEventListener("online", poll);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", poll);
      window.removeEventListener("online", poll);
    };
  }, [key]);
}
