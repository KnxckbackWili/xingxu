import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api/client";
export function useSnapshot<T extends { rev?: number | string }>(path: string) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const rev = useRef<number | string>();
  const activePath = useRef(path);
  const sequence = useRef(0);
  const refresh = useCallback(
    async (force = false) => {
      const p = path,
        requestId = ++sequence.current;
      try {
        const value = await api<T>(
          !force && rev.current !== undefined
            ? `${p}${p.includes("?") ? "&" : "?"}rev=${encodeURIComponent(rev.current)}`
            : p,
        );
        if (activePath.current !== p || requestId !== sequence.current) return;
        if (value) {
          setData(value);
          rev.current = value.rev;
        }
        setError("");
      } catch (e) {
        if (activePath.current === p && requestId === sequence.current)
          setError((e as Error).message);
      } finally {
        if (activePath.current === p && requestId === sequence.current)
          setLoading(false);
      }
    },
    [path],
  );
  useEffect(() => {
    activePath.current = path;
    rev.current = undefined;
    setData(undefined);
    setLoading(true);
    void refresh(true);
    const tick = () => {
      if (!document.hidden && navigator.onLine) void refresh();
    };
    const id = setInterval(tick, 4000);
    document.addEventListener("visibilitychange", tick);
    window.addEventListener("online", tick);
    return () => {
      sequence.current++;
      clearInterval(id);
      document.removeEventListener("visibilitychange", tick);
      window.removeEventListener("online", tick);
    };
  }, [path, refresh]);
  return { data, setData, refresh, loading, error };
}
