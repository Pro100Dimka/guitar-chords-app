import { useEffect, useLayoutEffect, useRef, useState } from "react";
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
  prepareStandaloneDrumLoop,
  stopMetronomeSounds,
  type MetronomeVoice
} from "../../components/metronome-audio";
import { clearDrumKitLights, lightDrumHit, useDrumKitLights } from "./drum-kit";

const clock = globalThis as unknown as { performance: { now: () => number } };
export const metronomeNow = () => clock.performance.now();

export function useMetronome(settings: MetronomeSettings) {
  const focused = useIsFocused();
  const [running, setRunning] = useState(false);
  const activeRun = useRef<AbortController | null>(null);
  const swing = useRef(new Animated.Value(0)).current;
  const beatLight = useRef(new Animated.Value(0)).current;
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
    if (focused) prepareMetronomeSounds(voice);
    else setRunning(false);
  }, [focused, voice]);

  useEffect(() => {
    if (!focused || running || !selectedGroove) return;
    const preparation = new AbortController();
    // Let rapid tempo or preset changes settle before building the next loop.
    const timer = setTimeout(() => {
      void prepareStandaloneDrumLoop(
        current.current,
        beatMs,
        beats,
        preparation.signal
      ).catch((error) => {
        if (!preparation.signal.aborted)
          console.warn("Could not warm metronome drums", error);
      });
    }, 120);
    return () => {
      clearTimeout(timer);
      preparation.abort();
    };
  }, [
    beatMs,
    beats,
    focused,
    legacyDrumAccent,
    meter,
    running,
    selectedGroove
  ]);

  useEffect(() => {
    const stop = () => {
      if (activeRun.current) {
        activeRun.current.abort();
        stopMetronomeSounds(voice);
      }
      setRunning(false);
    };
    const subscription = AppState.addEventListener("change", (state) => {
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
    if (!running || !focused) return;
    const preparation = new AbortController();
    activeRun.current = preparation;
    let origin = 0;
    const pulseMs = beatMs / division;
    let last = -1;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      if (preparation.signal.aborted) return;
      const elapsed = metronomeNow() - origin;
      const index = Math.max(0, Math.floor(elapsed / pulseMs));
      if (index > last) {
        const beat = Math.floor(index / division);
        const lateness = elapsed - index * pulseMs;
        // Drum loops use late ticks to update their phase and kit lights.
        if (drumsSelected || lateness <= Math.min(100, pulseMs / 2)) {
          playMetronomePulse(
            current.current,
            index,
            beats,
            voice,
            beatMs,
            lateness
          );
        }
        if (Math.floor(last / division) !== beat) {
          const beatInBar = beat % beats;
          const countLight = beatCountLights[beatInBar];
          if (countLight && !drumsSelected) {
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
      if (preparation.signal.aborted) return;
      origin = metronomeNow();
      tick();
    };
    if (drumsSelected) {
      const prepareCurrentLoop = async () => {
        while (!preparation.signal.aborted) {
          const snapshot = current.current;
          await prepareStandaloneDrumLoop(
            snapshot,
            beatMs,
            beats,
            preparation.signal
          );
          // Older bridges bake the accent into the prepared audio.
          if (
            performanceAudio.drumGrooveLoopSupported ||
            snapshot.accent === current.current.accent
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
      if (activeRun.current === preparation) activeRun.current = null;
      clearTimeout(timer);
      swing.stopAnimation();
      swing.setValue(0);
      beatLight.stopAnimation();
      beatLight.setValue(0);
      beatCountLights.forEach((light) => {
        light.stopAnimation();
        light.setValue(0);
      });
      stopMetronomeSounds(voice);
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
    running,
    selectedGroove,
    swing,
    voice
  ]);

  return { running, setRunning, swing, beatLight, drumLights, beatCountLights };
}
