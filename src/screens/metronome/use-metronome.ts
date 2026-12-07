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
  stopMetronomeSounds,
  type MetronomeVoice
} from "../../components/metronome-audio";
import { clearDrumKitLights, lightDrumHit, useDrumKitLights } from "./drum-kit";

const clock = globalThis as unknown as { performance: { now: () => number } };
export const metronomeNow = () => clock.performance.now();

export function useMetronome(settings: MetronomeSettings) {
  const focused = useIsFocused();
  const [running, setRunning] = useState(false);
  const swing = useRef(new Animated.Value(0)).current;
  const beatLight = useRef(new Animated.Value(0)).current;
  const [beatCountLights] = useState(() =>
    divisions.map(() => new Animated.Value(0))
  );
  const voice = useRef<MetronomeVoice>({ standalone: true }).current;
  const drumLights = useDrumKitLights();
  const drumsSelected = settings.sound === "drums";
  const selectedGroove = drumsSelected ? settings.groove : null;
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
    if (!running || !focused) return;
    const origin = metronomeNow();
    const pulseMs = beatMs / division;
    let last = -1;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      const elapsed = metronomeNow() - origin;
      const index = Math.max(0, Math.floor(elapsed / pulseMs));
      if (index > last) {
        const beat = Math.floor(index / division);
        playMetronomePulse(
          current.current,
          index,
          beats,
          voice,
          beatMs,
          elapsed - index * pulseMs
        );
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
    tick();
    return () => {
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
