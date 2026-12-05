import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Animated, AppState, Easing } from "react-native";
import { useIsFocused } from "@react-navigation/native";
import { performanceAudio } from "../../components/performance-audio";
import type { MetronomeSettings } from "../../components/metronome-settings";
import {
  playMetronomePulse,
  prepareMetronomeSounds,
  stopMetronomeSounds,
  type MetronomeVoice
} from "../../components/metronome-audio";

const clock = globalThis as unknown as { performance: { now: () => number } };
export const metronomeNow = () => clock.performance.now();

export function useMetronome(settings: MetronomeSettings) {
  const focused = useIsFocused();
  const [running, setRunning] = useState(false);
  const [pulse, setPulse] = useState(0);
  const swing = useRef(new Animated.Value(0)).current;
  const voice = useRef<MetronomeVoice>({ standalone: true }).current;
  const current = useRef(settings);
  const { bpm, meter, division } = settings;
  const beats = Number(meter.split("/")[0]);

  useLayoutEffect(() => {
    current.current = settings;
  }, [settings]);

  useEffect(() => {
    if (focused) prepareMetronomeSounds(voice);
    else setRunning(false);
  }, [focused, voice]);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") setRunning(false);
    });
    const audio = performanceAudio.listen((event) => {
      if (event.state === "playbackInterrupted") setRunning(false);
    });
    return () => {
      subscription.remove();
      audio.remove();
    };
  }, []);

  useLayoutEffect(() => {
    setPulse(0);
    if (!running || !focused) return;
    const origin = metronomeNow();
    const beatMs = 60_000 / bpm;
    const pulseMs = beatMs / division;
    let last = -1;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      const elapsed = metronomeNow() - origin;
      const index = Math.max(0, Math.floor(elapsed / pulseMs));
      if (index > last) {
        const beat = Math.floor(index / division);
        playMetronomePulse(current.current, index, beats, voice);
        setPulse(index % (beats * division));
        if (Math.floor(last / division) !== beat) {
          const position = beat % 2;
          swing.setValue(position);
          Animated.timing(swing, {
            toValue: 1 - position,
            duration: Math.max(1, (beat + 1) * beatMs - elapsed),
            easing: Easing.inOut(Easing.sin),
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
    tick();
    return () => {
      clearTimeout(timer);
      swing.stopAnimation();
      swing.setValue(0);
      stopMetronomeSounds(voice);
    };
  }, [beats, bpm, division, focused, meter, running, swing, voice]);

  return { running, setRunning, pulse, beats, swing };
}
