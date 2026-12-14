import { useCallback, useEffect, useRef, useState } from "react";
import { backend, type WatchWorkspace } from "@/lib/backend";

export function useWatchWorkspace() {
  const [data, setData] = useState<WatchWorkspace | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const seq = useRef(0);
  const writing = useRef(false);
  const reload = useCallback(async () => {
    if (writing.current) return;
    const request = ++seq.current;
    setError("");
    try {
      const next = await backend.watchWorkspace();
      if (request === seq.current) setData(next);
    } catch (e) {
      if (request === seq.current) setError(e instanceof Error ? e.message : String(e));
    }
  }, []);
  useEffect(() => { void reload(); return () => { seq.current++; }; }, [reload]);

  const act = async (action: string, fields: Record<string, unknown>) => {
    if (writing.current) return false;
    writing.current = true;
    const request = ++seq.current;
    setError("");
    setBusy(true);
    try {
      const next = await backend.watchWorkspaceAction({ ...fields, action });
      if (request === seq.current) setData(next);
      return true;
    } catch (e) {
      if (request === seq.current) setError(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      writing.current = false;
      if (request === seq.current) setBusy(false);
    }
  };
  return { data, busy, error, act, reload };
}
