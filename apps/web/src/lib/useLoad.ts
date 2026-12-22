import { useCallback, useEffect, useState } from "react";
import { api, errorMessage } from "./api.ts";

/** Loads data from the API when the path changes, ignoring replies that arrive too late. */
export function useLoad<T>(path: string) {
  const [state, setState] = useState<{ path: string; data?: T; error?: string }>({ path });
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let current = true;
    api<T>(path).then(
      (data) => current && setState({ path, data }),
      (err: unknown) => current && setState({ path, error: errorMessage(err) }),
    );
    return () => {
      current = false;
    };
  }, [path, version]);
  const reload = useCallback(() => setVersion((v) => v + 1), []);
  // Never show the previous path's data while the next one loads.
  return { data: state.path === path ? state.data : undefined, error: state.path === path ? state.error : undefined, reload };
}
