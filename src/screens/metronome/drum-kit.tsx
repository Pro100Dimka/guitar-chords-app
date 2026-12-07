import React, { memo, useState } from "react";
import { Animated, Image, StyleSheet, View } from "react-native";
import Svg, { Ellipse, Line, Rect } from "react-native-svg";
import type { MetronomeVoice } from "../../components/metronome-audio";
import type { MetronomeSettings } from "../../components/metronome-settings";
import { yamahaHitMask, yamahaPattern } from "../../components/yamaha-groove";

const pads = {
  kick: { cx: 383, cy: 366, rx: 120, ry: 122 },
  snare: { cx: 202, cy: 239, rx: 73, ry: 20 },
  hat: { cx: 108, cy: 168, rx: 69, ry: 11 },
  crash: { cx: 217, cy: 64, rx: 88, ry: 22 }
} as const;
type Pad = keyof typeof pads;
const padNames = Object.keys(pads) as Pad[];
type DrumPart = Parameters<NonNullable<MetronomeVoice["onDrumHit"]>>[1];
const grooveSteps = Array.from({ length: 16 }, (_, step): Pad[] => {
  const beat = Math.floor(step / 2);
  if (step % 2 !== 0) return [beat === 7 ? "crash" : "hat"];
  return [beat % 2 === 0 ? "kick" : "snare", beat === 0 ? "crash" : "hat"];
});
const grooveRows = [["hat", "crash"], ["snare"], ["kick"]] satisfies Pad[][];
const recordedHitPads = [
  ["kick", 1],
  ["snare", 2],
  ["hat", 4],
  ["crash", 8]
] as const;
const padsForHits = (hits: number) =>
  recordedHitPads.filter(([, bit]) => hits & bit).map(([pad]) => pad);

export function useDrumKitLights() {
  const [lights] = useState(() => ({
    kick: new Animated.Value(0),
    snare: new Animated.Value(0),
    hat: new Animated.Value(0),
    crash: new Animated.Value(0)
  }));
  return lights;
}

type Lights = ReturnType<typeof useDrumKitLights>;

// The mixed recording alternates kick and snare over eighth-note cymbals.
export function lightDrumHit(
  lights: Lights,
  beat: number,
  part: DrumPart,
  hits?: number
) {
  const struck =
    hits === undefined
      ? grooveSteps[beat * 2 + (part === "offbeat" ? 1 : 0)]
      : padsForHits(hits);
  struck.forEach((pad) => {
    const light = lights[pad];
    light.setValue(1);
    Animated.timing(light, {
      toValue: 0,
      duration: pad === "crash" ? 220 : 150,
      useNativeDriver: true,
      isInteraction: false
    }).start();
  });
}

export const DrumGroovePattern = memo(function DrumGroovePattern({
  groove,
  meter
}: {
  groove: MetronomeSettings["groove"];
  meter: MetronomeSettings["meter"];
}) {
  const pattern = yamahaPattern(groove, meter);
  const beatsPerBar = Number(meter.split("/")[0]);
  const displayedBeats = Math.min(pattern.beats, beatsPerBar * 2);
  const subdivisions = meter.endsWith("/8") ? 1 : 2;
  const steps: Pad[][] = Array.from(
    { length: displayedBeats * subdivisions },
    () => []
  );
  for (const [position, instrument] of pattern.hits) {
    const step = steps[Math.floor(position * subdivisions + 0.125)];
    if (step) step.push(...padsForHits(yamahaHitMask(instrument)));
  }
  const stepWidth = 160 / steps.length;
  return (
    <Svg
      width="100%"
      height="42"
      viewBox="0 0 168 34"
      preserveAspectRatio="none"
      testID="metronome-groove-pattern"
    >
      {displayedBeats > beatsPerBar && (
        <Line x1={84} x2={84} y1={3} y2={31} stroke="#A97A44" />
      )}
      {steps.flatMap((hits, step) =>
        grooveRows.map((row, lane) => (
          <Rect
            key={`${step}-${lane}`}
            x={4 + (step + 0.2) * stepWidth}
            y={4 + lane * 9}
            width={stepWidth * 0.6}
            height={5}
            rx={1.5}
            fill={
              row.some((pad) => hits.includes(pad))
                ? lane === 0 && hits.includes("crash")
                  ? "#FFF0BF"
                  : "#FFC35A"
                : "#604A33"
            }
          />
        ))
      )}
    </Svg>
  );
});

export function clearDrumKitLights(lights: Lights) {
  padNames.forEach((pad) => {
    lights[pad].stopAnimation();
    lights[pad].setValue(0);
  });
}

export const DrumKit = memo(function DrumKit({ lights }: { lights: Lights }) {
  return (
    <View style={styles.kit} testID="metronome-drum-kit">
      <Image
        source={require("../../../assets/metronome/drum-kit.png")}
        style={styles.artwork}
      />
      {padNames.map((pad) => (
        <Animated.View
          key={pad}
          pointerEvents="none"
          style={[StyleSheet.absoluteFillObject, { opacity: lights[pad] }]}
        >
          <Svg width="100%" height="100%" viewBox="0 0 768 512">
            <Ellipse
              {...pads[pad]}
              fill="#FFBC50"
              fillOpacity={0.25}
              stroke="#FFAA43"
              strokeWidth={12}
              strokeOpacity={0.35}
            />
            <Ellipse
              {...pads[pad]}
              fill="none"
              stroke="#FFE9AF"
              strokeWidth={4}
            />
          </Svg>
        </Animated.View>
      ))}
    </View>
  );
});

const styles = StyleSheet.create({
  kit: { width: "100%", aspectRatio: 768 / 512 },
  artwork: { width: "100%", height: "100%" }
});
