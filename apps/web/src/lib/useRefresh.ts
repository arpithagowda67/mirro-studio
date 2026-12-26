import { useEffect } from "react";

const EVERY_MS = 10_000;

/** Calls `look` now and then and when the window is used again, so that invitations show up by themselves. Not in a hidden tab. */
export function useRefresh(look: () => unknown) {
  useEffect(() => {
    const visit = () => {
      if (!document.hidden) look();
    };
    const timer = setInterval(visit, EVERY_MS);
    window.addEventListener("focus", visit);
    document.addEventListener("visibilitychange", visit);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", visit);
      document.removeEventListener("visibilitychange", visit);
    };
  }, [look]);
}
