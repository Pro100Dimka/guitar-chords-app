import { useCallback, useLayoutEffect, useMemo, useRef } from "react";
import { AppState } from "react-native";
import {
  guitarNoteKey,
  tabNoteExpression,
  warmGuitar
} from "../../components/guitar-audio";
import { performanceAudio } from "../../components/performance-audio";
import {
  BASS_TUNING,
  TAB_TUNING,
  TabNote,
  Tablature
} from "../../components/tablature";
import { bassNoteKey, prepareBassNote } from "../../components/bass-audio";
import { drumLane, drumScoreKey } from "../../components/tablature-drums";
import { prepareScoreDrum } from "../../components/yamaha-groove";

type Voice = { note: TabNote; key: string };
type Preparation = {
  voices: Voice[];
  controller: AbortController;
  ready: boolean;
  result: Promise<boolean>;
};

const matchesVoices = (
  work: Preparation | null,
  voices: readonly Voice[]
): boolean =>
  !!work &&
  !work.controller.signal.aborted &&
  work.voices.length === voices.length &&
  voices.every(({ key }, index) => work.voices[index].key === key);

/** Audition successful note edits without changing the score or transport. */
export function useTablaturePreview(
  enabled: boolean,
  tempo = 80,
  pitches?: readonly number[],
  instrument?: Tablature["instrument"]
) {
  const tuning = pitches ?? (instrument === "bass" ? BASS_TUNING : TAB_TUNING);
  // Normalizing an edit copies the pitches of an imported score.
  // Only a different sounding tuning should cancel that edit's audition.
  const tuningKey = tuning.join(",");
  const context = useMemo(
    () => ({ enabled, tempo, tuningKey, instrument }),
    [enabled, tempo, tuningKey, instrument]
  );
  const liveContext = useRef<typeof context | null>(null);
  const foreground = useRef(
    AppState.currentState !== "background" &&
      AppState.currentState !== "inactive"
  );
  const pending = useRef<Preparation | null>(null);
  const primed = useRef<Preparation | null>(null);
  const soundingStrings = useRef<number[]>([]);

  const abortPending = useCallback(() => {
    pending.current?.controller.abort();
    primed.current?.controller.abort();
    pending.current = null;
    primed.current = null;
  }, []);
  const relinquish = useCallback(() => {
    abortPending();
    // Shared string voices may already belong to playback by the time React
    // runs cleanup. Only an explicit cancellation before handoff may stop one.
    soundingStrings.current = [];
  }, [abortPending]);

  useLayoutEffect(() => {
    liveContext.current = context;
    return () => {
      liveContext.current = null;
      relinquish();
    };
  }, [context, relinquish]);
  useLayoutEffect(() => {
    const appState = AppState.addEventListener("change", (state) => {
      foreground.current = state === "active";
      if (!foreground.current) relinquish();
    });
    const audio = performanceAudio.listen((event) => {
      if (
        event.state === "playbackInterrupted" ||
        event.state === "interrupted"
      )
        relinquish();
    });
    return () => {
      appState.remove();
      audio.remove();
    };
  }, [relinquish]);

  const cancelPreview = useCallback(() => {
    if (liveContext.current !== context) return;
    abortPending();
    soundingStrings.current.forEach((string) =>
      performanceAudio.stopGuitarString(string)
    );
    soundingStrings.current = [];
  }, [abortPending, context]);

  const voicesFor = useCallback(
    (notes: TabNote | TabNote[]): Voice[] => {
      if (liveContext.current !== context || !enabled || !foreground.current)
        return [];
      return (Array.isArray(notes) ? notes : [notes])
        .filter(
          ({ string, fret }) =>
            Number.isInteger(string) &&
            string >= 0 &&
            string < tuning.length &&
            Number.isInteger(fret) &&
            fret >= 0 &&
            fret <= 24
        )
        .map((note) => ({
          note,
          key:
            instrument === "drums"
              ? drumScoreKey(drumLane(note.string, note.fret))
              : instrument === "bass"
                ? bassNoteKey(note, note.string, tuning[note.string])
                : guitarNoteKey(note, tempo, tuning)
        }));
    },
    [context, enabled, tempo, tuning, instrument]
  );
  const prepare = useCallback(
    (voices: Voice[]): Preparation => {
      const controller = new AbortController();
      const work: Preparation = {
        voices,
        controller,
        ready: false,
        result: Promise.all(
          voices.map(async ({ note, key }) => {
            if (instrument === "drums")
              return prepareScoreDrum(
                drumLane(note.string, note.fret),
                controller.signal
              );
            if (instrument === "bass")
              return prepareBassNote(
                note,
                note.string,
                tuning[note.string],
                100,
                controller.signal
              );
            if (
              performanceAudio.preparedFingeringSupported &&
              (await performanceAudio.prepareFingering(key, ""))
            )
              return;
            if (controller.signal.aborted) return;
            await warmGuitar(
              [tuning[note.string] + note.fret],
              440,
              controller.signal,
              note.string,
              tabNoteExpression(note, tempo),
              true
            );
          })
        ).then(
          () => (work.ready = !controller.signal.aborted),
          () => {
            if (primed.current === work) primed.current = null;
            return false;
          }
        )
      };
      return work;
    },
    [tempo, tuning, instrument]
  );

  const primePreview = useCallback(
    (notes: TabNote[]) => {
      const voices = voicesFor(notes);
      if (!voices.length) return;
      if (matchesVoices(pending.current, voices)) return;
      primed.current?.controller.abort();
      const work = prepare(voices);
      primed.current = work;
      return () => {
        // Pressability can send press-out just before the accepted press in the
        // same event. Let that press take ownership before cancelling a drag out.
        queueMicrotask(() => {
          if (primed.current !== work) return;
          work.controller.abort();
          primed.current = null;
        });
      };
    },
    [prepare, voicesFor]
  );

  const preview = useCallback(
    (notes: TabNote | TabNote[]) => {
      const voices = voicesFor(notes);
      if (!voices.length) return;
      if (matchesVoices(pending.current, voices)) {
        primed.current?.controller.abort();
        primed.current = null;
        return;
      }
      pending.current?.controller.abort();
      const previous = primed.current;
      primed.current = null;
      let work: Preparation;
      if (previous && matchesVoices(previous, voices)) {
        work = previous;
      } else {
        previous?.controller.abort();
        work = prepare(voices);
      }
      pending.current = work;
      const play = (ready: boolean) => {
        if (pending.current !== work) return;
        pending.current = null;
        if (
          !ready ||
          work.controller.signal.aborted ||
          liveContext.current !== context ||
          !foreground.current
        )
          return;
        try {
          // Drum and bass samples ring across successive edits on other lanes.
          if (!instrument) {
            soundingStrings.current.forEach((string) =>
              performanceAudio.stopGuitarString(string)
            );
            soundingStrings.current = voices.map(({ note }) => note.string);
          }
          voices.forEach(({ note, key }) =>
            performanceAudio.guitarString(key, note.string)
          );
        } catch {
          // Losing the native player must not interrupt the accepted edit.
        }
      };
      if (work.ready) play(true);
      else void work.result.then(play);
    },
    [context, prepare, voicesFor, instrument]
  );

  return { preview, cancelPreview, primePreview };
}
