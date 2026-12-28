import {
  type SetStateAction,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState
} from "react";
import { Animated, AppState, Easing } from "react-native";
import { useIsFocused } from "@react-navigation/native";
import { performanceAudio } from "../../components/performance-audio";
import {
  metronomeBeatMs,
  metronomeDivision,
  divisions,
  type MetronomeSettings
} from "../../components/metronome-settings";
import {
  playMetronomePulse,
  prepareMetronomeSounds,
  preloadClick,
  prepareDrumLoop,
  stopMetronomeSounds,
  type MetronomeVoice
} from "../../components/metronome-audio";
import { clearDrumKitLights, lightDrumHit, useDrumKitLights } from "./drum-kit";

const clock = globalThis as unknown as { performance: { now: () => number } };
export const metronomeNow = () => clock.performance.now();
const appInBackground = () =>
  AppState.currentState === "background" ||
  AppState.currentState === "inactive";

type DrumPreload = {
  controller: AbortController;
  settings: MetronomeSettings;
  beatMs: number;
  wave?: Promise<string>;
};

export function useMetronome(settings: MetronomeSettings) {
  const focused = useIsFocused();
  // An interruption aborts the clock immediately. A batched stop and restart
  // must create a new run even when the final button state is unchanged.
  const [run, setRunning] = useReducer(
    (state: { running: boolean }, action: SetStateAction<boolean>) => {
      const next =
        typeof action === "function" ? action(state.running) : action;
      return next === state.running ? state : { running: next };
    },
    { running: false }
  );
  const { running } = run;
  const [foreground, setForeground] = useState(() => !appInBackground());
  const activeRun = useRef<AbortController | null>(null);
  const playingGroove = useRef<MetronomeSettings["groove"] | null>(null);
  const nextGroove = useRef<MetronomeSettings["groove"] | null>(null);
  const drumPreload = useRef<DrumPreload | null>(null);
  const [swing] = useState(() => new Animated.Value(0));
  const [beatLight] = useState(() => new Animated.Value(0));
  const [beatCountLights] = useState(() =>
    divisions.map(() => new Animated.Value(0))
  );
  const voice = useRef<MetronomeVoice>({ standalone: true }).current;
  const drumLights = useDrumKitLights();
  const drumsSelected = settings.sound === "drums";
  const selectedGroove = drumsSelected ? settings.groove : null;
  const legacyDrumAccent =
    drumsSelected && !performanceAudio.drumGrooveLoopSupported
      ? settings.accent
      : undefined;
  const current = useRef(settings);
  const { meter } = settings;
  const beatMs = metronomeBeatMs(settings);
  const division = metronomeDivision(settings);
  const beats = Number(meter.split("/")[0]);

  useLayoutEffect(() => {
    current.current = settings;
  }, [settings]);
  useLayoutEffect(() => {
    if (!focused || !running || !drumsSelected) return;
    voice.onDrumHit = (beat, part, hits) =>
      lightDrumHit(drumLights, beat, part, hits);
    return () => {
      delete voice.onDrumHit;
      clearDrumKitLights(drumLights);
    };
  }, [drumLights, drumsSelected, focused, running, voice]);

  useEffect(() => {
    if (foreground && focused && !running)
      return preloadClick(settings, beats, beatMs);
  }, [beatMs, beats, focused, foreground, running, settings]);

  useEffect(() => {
    if (focused && foreground) prepareMetronomeSounds(voice, current.current);
    else setRunning(false);
  }, [focused, foreground, settings.sound, settings.vibration, voice]);

  useEffect(() => {
    if (!foreground || !focused || running || !selectedGroove) return;
    const preparation = new AbortController();
    const preload: DrumPreload = {
      controller: preparation,
      settings: current.current,
      beatMs
    };
    drumPreload.current = preload;
    // Let rapid tempo or preset changes settle before building the next loop.
    const timer = setTimeout(() => {
      if (preparation.signal.aborted || appInBackground()) return;
      preload.wave = prepareDrumLoop(
        preload.settings,
        beatMs,
        beats,
        preparation.signal
      );
      void preload.wave.catch((error) => {
        if (drumPreload.current === preload) drumPreload.current = null;
        if (!preparation.signal.aborted && activeRun.current !== preparation)
          console.warn("Could not warm metronome drums", error);
      });
    }, 120);
    return () => {
      clearTimeout(timer);
      // The layout effect can take ownership of this render when Play is tapped.
      if (activeRun.current !== preparation) preparation.abort();
      if (drumPreload.current === preload) drumPreload.current = null;
    };
  }, [
    beatMs,
    beats,
    focused,
    foreground,
    legacyDrumAccent,
    meter,
    running,
    selectedGroove
  ]);

  useEffect(() => {
    const stop = () => {
      drumPreload.current?.controller.abort();
      if (activeRun.current) {
        activeRun.current.abort();
        stopMetronomeSounds(voice);
      }
      setRunning(false);
    };
    const subscription = AppState.addEventListener("change", (state) => {
      setForeground(state === "active");
      if (state !== "active") stop();
    });
    const audio = performanceAudio.listen((event) => {
      if (event.state === "playbackInterrupted") stop();
    });
    return () => {
      subscription.remove();
      audio.remove();
    };
  }, [voice]);

  useLayoutEffect(() => {
    if (!run.running || !focused) return;
    const canStart = () => {
      if (!appInBackground()) return true;
      setRunning(false);
      return false;
    };
    if (!canStart()) return;
    const preload = drumPreload.current;
    const matchingPreload =
      drumsSelected &&
      preload?.wave &&
      !preload.controller.signal.aborted &&
      preload.beatMs === beatMs &&
      preload.settings.meter === meter &&
      preload.settings.groove === current.current.groove &&
      (performanceAudio.drumGrooveLoopSupported ||
        preload.settings.accent === current.current.accent)
        ? preload
        : null;
    const preparation = matchingPreload?.controller ?? new AbortController();
    activeRun.current = preparation;
    let origin = 0;
    const pulseMs = beatMs / division;
    let last = -1;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      if (preparation.signal.aborted) return;
      let elapsed = metronomeNow() - origin;
      let index = Math.max(0, Math.floor(elapsed / pulseMs));
      if (index > last) {
        if (
          nextGroove.current &&
          nextGroove.current === current.current.groove
        ) {
          // The replacement starts on a beat. Keep the old loop and lights
          // running until the complete new waveform is available.
          playingGroove.current = nextGroove.current;
          nextGroove.current = null;
          origin += index * pulseMs;
          elapsed -= index * pulseMs;
          index = 0;
          last = -1;
        }
        const beat = Math.floor(index / division);
        const lateness = elapsed - index * pulseMs;
        // Drum loops use late ticks to update their phase and kit lights.
        if (drumsSelected || lateness <= Math.min(100, pulseMs / 2)) {
          playMetronomePulse(
            playingGroove.current &&
              playingGroove.current !== current.current.groove
              ? { ...current.current, groove: playingGroove.current }
              : current.current,
            index,
            beats,
            voice,
            beatMs,
            lateness
          );
        }
        if (!drumsSelected && Math.floor(last / division) !== beat) {
          const beatInBar = beat % beats;
          const countLight = beatCountLights[beatInBar];
          if (countLight) {
            countLight.setValue(1);
            Animated.timing(countLight, {
              toValue: 0,
              duration: Math.min(170, beatMs * 0.7),
              useNativeDriver: true,
              isInteraction: false
            }).start();
          }
          beatLight.setValue(beat % beats === 0 ? 1 : 0.55);
          Animated.timing(beatLight, {
            toValue: 0,
            duration: Math.min(160, beatMs * 0.65),
            useNativeDriver: true,
            isInteraction: false
          }).start();
          const position = beat % 2;
          swing.setValue(position + (elapsed - beat * beatMs) / beatMs);
          Animated.timing(swing, {
            toValue: position + 1,
            duration: Math.max(1, (beat + 1) * beatMs - elapsed),
            easing: Easing.linear,
            useNativeDriver: true,
            isInteraction: false
          }).start();
        }
        last = index;
      }
      timer = setTimeout(
        tick,
        Math.max(1, origin + (index + 1) * pulseMs - metronomeNow())
      );
    };
    const start = () => {
      if (preparation.signal.aborted || !canStart()) return;
      if (drumsSelected) playingGroove.current = current.current.groove;
      origin = metronomeNow();
      tick();
    };
    if (drumsSelected) {
      const prepareCurrentLoop = async () => {
        let pending = matchingPreload?.wave;
        while (!preparation.signal.aborted) {
          const snapshot = current.current;
          await (pending ??
            prepareDrumLoop(snapshot, beatMs, beats, preparation.signal));
          pending = undefined;
          // Older bridges bake the accent into the prepared audio.
          if (
            snapshot.groove === current.current.groove &&
            (performanceAudio.drumGrooveLoopSupported ||
              snapshot.accent === current.current.accent)
          )
            return;
        }
      };
      void prepareCurrentLoop()
        .then(start)
        .catch((error) => {
          if (preparation.signal.aborted) return;
          console.warn("Could not prepare metronome drums", error);
          setRunning(false);
        });
    } else start();
    return () => {
      preparation.abort();
      playingGroove.current = null;
      nextGroove.current = null;
      if (activeRun.current === preparation) activeRun.current = null;
      clearTimeout(timer);
      stopMetronomeSounds(voice);
      if (drumsSelected) return;
      swing.stopAnimation();
      swing.setValue(0);
      beatLight.stopAnimation();
      beatLight.setValue(0);
      beatCountLights.forEach((light) => {
        light.stopAnimation();
        light.setValue(0);
      });
    };
  }, [
    beatLight,
    beats,
    beatMs,
    division,
    beatCountLights,
    drumsSelected,
    focused,
    meter,
    run,
    swing,
    voice
  ]);

  useLayoutEffect(() => {
    const owner = activeRun.current;
    if (
      !owner ||
      !playingGroove.current ||
      !selectedGroove ||
      playingGroove.current === selectedGroove
    )
      return;
    const controller = new AbortController();
    const cancel = () => controller.abort();
    owner.signal.addEventListener("abort", cancel);
    void prepareDrumLoop(current.current, beatMs, beats, controller.signal)
      .then(() => {
        if (!controller.signal.aborted) nextGroove.current = selectedGroove;
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        console.warn("Could not prepare drum change", error);
        setRunning(false);
      });
    return () => {
      owner.signal.removeEventListener("abort", cancel);
      cancel();
      nextGroove.current = null;
    };
  }, [selectedGroove, beatMs, beats, legacyDrumAccent]);

  return { running, setRunning, swing, beatLight, drumLights, beatCountLights };
}
