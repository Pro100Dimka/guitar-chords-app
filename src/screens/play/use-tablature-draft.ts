import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { sameTablature } from "../../components/tablature";
import {
  DraftBaseline,
  readTablatureDraft,
  writeTablatureDraft,
  TablatureDraft
} from "../../components/tablature-draft";

export type TabDraftStatus =
  | "loading"
  | "saving"
  | "saved"
  | "restored"
  | "readError"
  | "writeError";

function sameDraft(left: TablatureDraft | null, right: TablatureDraft) {
  return (
    left === right ||
    (left !== null &&
      left.song?.id === right.song?.id &&
      left.song?.title === right.song?.title &&
      (left.practice === right.practice ||
        JSON.stringify(left.practice) === JSON.stringify(right.practice)) &&
      sameTablature(left.tab, right.tab) &&
      sameTablature(left.savedTab, right.savedTab))
  );
}

/** Keep a recoverable working copy separate from the user's saved library. */
export function useTablatureDraft(
  draft: TablatureDraft,
  active: boolean,
  onRestore: (draft: TablatureDraft) => void
) {
  const [ready, setReady] = useState(false);
  const [status, setStatus] = useState<TabDraftStatus>("loading");
  const current = useRef({ draft, onRestore });
  current.current = { draft, onRestore };
  const mounted = useRef(false);
  const hydrated = useRef(false);
  const saved = useRef<TablatureDraft | null>(null);
  const baseline = useRef<DraftBaseline["current"]>(undefined);
  const pending = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const firstUnsavedAt = useRef<number | null>(null);
  const request = useRef(0);
  const write = useRef(0);
  const savedWrite = useRef(0);
  const deferredWrite = useRef(false);
  const inFlight = useRef<{
    draft: TablatureDraft;
    result: Promise<void>;
  } | null>(null);

  const clearPending = useCallback(() => {
    if (pending.current !== undefined) clearTimeout(pending.current);
    pending.current = undefined;
  }, []);

  const flush = useCallback(
    (immediate = false): Promise<void> => {
      clearPending();
      if (!hydrated.current) return Promise.resolve();
      const value = current.current.draft;
      if (inFlight.current && sameDraft(inFlight.current.draft, value))
        return inFlight.current.result;
      if (inFlight.current && !immediate) {
        if (!deferredWrite.current) {
          deferredWrite.current = true;
          void inFlight.current.result.then(() => {
            if (!deferredWrite.current) return;
            deferredWrite.current = false;
            void flush();
          });
        }
        return inFlight.current.result;
      }
      if (!inFlight.current && sameDraft(saved.current, value)) {
        firstUnsavedAt.current = null;
        if (mounted.current)
          setStatus((value) =>
            value === "saving" || value === "writeError" ? "saved" : value
          );
        return Promise.resolve();
      }
      deferredWrite.current = false;
      const generation = ++write.current;
      firstUnsavedAt.current = null;
      if (mounted.current) setStatus("saving");
      const result = writeTablatureDraft(value, baseline).then(
        () => {
          // An earlier queued write can commit even when a newer one fails.
          // Track what is actually on disk before updating the latest UI status.
          if (generation >= savedWrite.current) {
            savedWrite.current = generation;
            saved.current = value;
          }
          if (generation !== write.current) return;
          inFlight.current = null;
          if (mounted.current && sameDraft(value, current.current.draft))
            setStatus("saved");
        },
        () => {
          if (generation !== write.current) return;
          inFlight.current = null;
          if (mounted.current) setStatus("writeError");
        }
      );
      inFlight.current = { draft: value, result };
      return result;
    },
    [clearPending]
  );

  const restore = useCallback(() => {
    const generation = ++request.current;
    hydrated.current = false;
    clearPending();
    setReady(false);
    setStatus("loading");
    void readTablatureDraft().then(
      (stored) => {
        if (!mounted.current || generation !== request.current) return;
        if (stored) current.current.onRestore(stored);
        saved.current = stored ?? current.current.draft;
        setReady(true);
        setStatus(stored ? "restored" : "saved");
      },
      () => {
        if (mounted.current && generation === request.current)
          setStatus("readError");
      }
    );
  }, [clearPending]);

  // A corrupt or unavailable draft is never silently replaced on startup.
  const startNew = useCallback(async () => {
    if (hydrated.current) return;
    const generation = ++request.current;
    setStatus("loading");
    try {
      await writeTablatureDraft(null);
      if (!mounted.current || generation !== request.current) return;
      saved.current = current.current.draft;
      setReady(true);
      setStatus("saved");
    } catch {
      if (mounted.current && generation === request.current)
        setStatus("readError");
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    restore();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") void flush(true);
    });
    return () => {
      mounted.current = false;
      subscription.remove();
      // Queue the final snapshot before a new editor can queue its restore.
      deferredWrite.current = false;
      void flush(true);
    };
  }, [flush, restore]);

  useEffect(() => {
    if (!ready) return;
    // Until React commits the restored document, a flush would save the empty editor.
    hydrated.current = true;
    if (!inFlight.current && sameDraft(saved.current, draft)) {
      firstUnsavedAt.current = null;
      setStatus((value) =>
        value === "saving" || value === "writeError" ? "saved" : value
      );
      return;
    }
    setStatus("saving");
    if (active) {
      firstUnsavedAt.current ??= Date.now();
      // Continuous playing must still checkpoint without waiting for silence.
      const delay = Math.max(
        0,
        Math.min(500, 2000 - (Date.now() - firstUnsavedAt.current))
      );
      pending.current = setTimeout(() => void flush(), delay);
    } else void flush();
    return clearPending;
  }, [active, clearPending, draft, flush, ready]);

  return {
    ready,
    status,
    retry: () => {
      if (hydrated.current) void flush();
      else restore();
    },
    startNew
  };
}
