import { useCallback, useEffect, useState } from "react";
import { api, ApiError, errorMessage } from "./api.ts";

/** True when trying again may work: the server was unreachable or failed. A 403 or 404 is a real answer. */
const isTemporary = (err: unknown) => !(err instanceof ApiError) || err.status === 0 || err.status >= 500;

/**
 * Loads data from the API when the path changes, ignoring replies that arrive too late.
 * After a temporary failure, `lastData` still has the data from the last successful load.
 */
export function useLoad<T>(path: string) {
  const [state, setState] = useState<{ path: string; data?: T; error?: string; lastData?: T }>({ path });
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let current = true;
    api<T>(path).then(
      (data) => current && setState({ path, data, lastData: data }),
      (err: unknown) => current && setState((old) => ({
          path,
          error: errorMessage(err),
          lastData: old.path === path && isTemporary(err) ? old.lastData : undefined,
        })),
    );
    return () => {
      current = false;
    };
  }, [path, version]);
  const reload = useCallback(() => setVersion((v) => v + 1), []);
  // Never show the previous path's data while the next one loads.
  const { data, error, lastData } = state.path === path ? state : ({} as Partial<typeof state>);
  return { data, error, lastData, reload };
}
