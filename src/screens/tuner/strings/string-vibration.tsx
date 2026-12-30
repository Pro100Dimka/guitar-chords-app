import {
  useSharedValue,
  withTiming,
  withRepeat,
  cancelAnimation,
  useDerivedValue,
  useAnimatedReaction,
  Easing,
  ReduceMotion,
  useReducedMotion
} from "react-native-reanimated";
import {
  type SkRuntimeEffect,
  Circle,
  Rect,
  Path,
  Shader,
  Skia,
  usePathInterpolation
} from "@shopify/react-native-skia";
import { PixelRatio, Platform } from "react-native";
import { FC, memo, useEffect, useMemo } from "react";
import { IString, StringWithVibrationProps } from "@/@interfaces";
const metal = `
  vec3 stringColor(float across, float y, float thickness, vec3 baseColor, float wound) {
    float cylinder = sqrt(max(0.0, 1.0 - across * across));
    float coil = 0.5 + 0.5 * sin((y / max(1.2, thickness * 0.65) + across * 0.12) * 6.2831853);
    float groove = pow(coil, 10.0) * wound;
    vec3 color = baseColor * (0.78 + cylinder * 0.28) * (1.0 - groove * 0.22);
    float specular = exp(-pow((across + 0.24) / 0.3, 2.0));
    color += vec3(0.98, 0.97, 0.93) * specular * mix(0.22, 0.16, wound);
    return clamp(color, 0.0, 1.0);
  }
`;
const effect = Skia.RuntimeEffect.Make(`
  uniform float thickness;
  uniform vec3 baseColor;
  uniform float wound;
  uniform float stringX;
  uniform float topX;
  uniform float top;
  uniform float bottom;
  uniform float amplitude;
  ${metal}
  half4 main(vec2 xy) {
    float along = clamp((xy.y - top) / max(1.0, bottom - top), 0.0, 1.0);
    float visibleAlong = clamp((xy.y - max(0.0, top)) / max(1.0, bottom - max(0.0, top)), 0.0, 1.0);
    float center = mix(topX, stringX, along) + amplitude * sin(visibleAlong * 3.14159265);
    float across = clamp((xy.x - center) / max(0.5, thickness * 0.5), -1.0, 1.0);
    return half4(stringColor(across, xy.y, thickness, baseColor, wound), 1.0);
  }
`);
const vibrationRange = [0, 1];
const playPathWidth = 20;
const vibrationThreshold = 0.003;

const getStringPath = (
  x: number,
  top: number,
  bottom: number,
  amplitude: number,
  topX = x
) => {
  const path = Skia.Path.Make();
  const steps = 32;
  const visibleTop = Math.max(0, top);
  const dy = (bottom - visibleTop) / steps;
  for (let i = 0; i <= steps; i++) {
    const y = visibleTop + i * dy;
    const offset = amplitude * Math.sin((i / steps) * Math.PI);
    const px =
      topX + (x - topX) * ((y - top) / Math.max(1, bottom - top)) + offset;
    if (i === 0) path.moveTo(px, y);
    else path.lineTo(px, y);
  }
  return path;
};
type MotionProps = Omit<
  StringWithVibrationProps,
  "x" | "topX" | "top" | "bottom" | "baseColor"
>;

function useOscillator({
  active,
  volume,
  plucks,
  bends,
  pluckLevels,
  index,
  thickness
}: MotionProps) {
  const reducedMotion = useReducedMotion();
  const progress = useSharedValue(0);
  const pluckAmplitude = useSharedValue(0);
  const oscillationWidth = bends
    ? Math.min(14, 10 + thickness)
    : Math.min(9, 4 + thickness);
  useAnimatedReaction(
    () => plucks.value[index] ?? 0,
    (next, previous) => {
      if (next === (previous ?? 0)) return;
      const level = pluckLevels?.value[index] ?? 1;
      if (!next || level <= vibrationThreshold) {
        pluckAmplitude.value = 0;
        return;
      }
      // The original decay is level * 2^(-10t). Keep its timing until the
      // oscillator stops, then settle at the center without drawing a tail.
      const end = Math.min(1, Math.log2(level / vibrationThreshold) / 10);
      pluckAmplitude.value = level;
      pluckAmplitude.value = withTiming(0, {
        duration: (reducedMotion ? 450 : 3000) * end,
        easing: (t) => 1 - Math.pow(2, -10 * end * t),
        // Functional touch feedback must not disappear when Android disables
        // decorative animations. Reduced motion gets one small settling bend.
        reduceMotion: ReduceMotion.Never
      });
    }
  );
  useAnimatedReaction(
    () =>
      (active && volume.value > vibrationThreshold) ||
      pluckAmplitude.value > vibrationThreshold,
    (sounding, previous) => {
      if (sounding === (previous ?? false)) return;
      if (sounding) {
        if (reducedMotion) {
          progress.value = 1;
          return;
        }
        progress.value = withRepeat(
          withTiming(1, {
            duration: 112 - index * 8,
            easing: Easing.inOut(Easing.sin),
            reduceMotion: ReduceMotion.Never
          }),
          -1,
          true,
          undefined,
          ReduceMotion.Never
        );
      } else {
        cancelAnimation(progress);
        progress.value = 0;
      }
    }
  );
  useEffect(
    () => () => {
      cancelAnimation(progress);
      cancelAnimation(pluckAmplitude);
    },
    [progress, pluckAmplitude]
  );
  return {
    progress,
    pluckAmplitude,
    pathWidth: bends ? playPathWidth : oscillationWidth,
    width: (reducedMotion ? 0.45 : 1) * oscillationWidth
  };
}

function useStringMotion(props: MotionProps) {
  const { active, volume, bends, index } = props;
  const { progress, pluckAmplitude, width, pathWidth } = useOscillator(props);
  const amplitude = useDerivedValue(() =>
    withTiming(active ? Math.min(Math.max(volume.value, 0) / 0.15, 1) : 0, {
      duration: 100,
      reduceMotion: ReduceMotion.Never
    })
  );
  const vibration = useDerivedValue(() => {
    const bend = bends?.value[index] ?? 0;
    if (bend !== 0) return 0.5 + bend / (2 * pathWidth);
    return (
      0.5 +
      ((progress.value - 0.5) *
        Math.max(amplitude.value, pluckAmplitude.value) *
        width) /
        pathWidth
    );
  });
  return { vibration, pathWidth };
}

const StringWithVibration: FC<StringWithVibrationProps> = ({
  x,
  topX = x,
  top,
  bottom,
  thickness,
  baseColor,
  active,
  volume,
  plucks,
  bends,
  pluckLevels,
  index
}) => {
  const { vibration, pathWidth } = useStringMotion({
    active,
    volume,
    plucks,
    bends,
    pluckLevels,
    index,
    thickness
  });
  const paths = useMemo(
    () => [
      getStringPath(x, top, bottom, -pathWidth, topX),
      getStringPath(x, top, bottom, pathWidth, topX)
    ],
    [x, topX, top, bottom, pathWidth]
  );
  // The metal highlight follows the same displaced centerline as the vibrating path.
  const uniforms = useDerivedValue(() => ({
    thickness,
    baseColor,
    wound: index < 4 ? 1 : 0,
    stringX: x,
    topX,
    top,
    bottom,
    amplitude: (vibration.value * 2 - 1) * pathWidth
  }));
  const animatedPath = usePathInterpolation(vibration, vibrationRange, paths);
  return (
    <>
      <Path
        path={animatedPath}
        style="stroke"
        strokeWidth={thickness}
        color={`rgb(${baseColor.map((value) => Math.round(value * 255)).join(",")})`}
      >
        {effect && <Shader source={effect} uniforms={uniforms} />}
      </Path>
      <Circle cx={x} cy={bottom} r={1.5} color="#514033" />
    </>
  );
};

export default memo(StringWithVibration);

// Parallel strings in Play can share one fragment pass while every possible
// bend stays in its own lane. The tuner and overlapping lanes use paths.
// The instrument owns immutable string definitions. Compile their fixed
// materials once instead of passing 24 floats across JSI on every frame.
const effects = new WeakMap<IString[], SkRuntimeEffect | null>();
export function parallelStringEffect(notes: IString[]) {
  if (Platform.OS !== "ios" && Platform.OS !== "android") return null;
  const cached = effects.get(notes);
  if (cached !== undefined) return cached;
  const material = notes
    .map((note, i) => {
      const data = [...(note.baseColor ?? [0, 0, 0]), note.thickness || 1];
      return `const float4 tone${i} = float4(${data.map((value) => value.toFixed(8)).join(",")});`;
    })
    .join("\n");
  const shader = Skia.RuntimeEffect.Make(`
  uniform float4 stage;
  uniform float3 low;
  uniform float3 high;
  ${material}
  ${metal}
  half4 main(vec2 xy) {
    float i = clamp(floor((xy.x - stage.x) / stage.y + 0.5), 0.0, 5.0);
    float a = i < 0.5 ? low.x : i < 1.5 ? low.y : i < 2.5 ? low.z
            : i < 3.5 ? high.x : i < 4.5 ? high.y : high.z;
    float x = xy.x - (stage.x + stage.y * i);
    if (abs(x) > abs(a) + 3.0) return half4(0.0);
    float4 tone = i < 0.5 ? tone0 : i < 1.5 ? tone1 : i < 2.5 ? tone2
                : i < 3.5 ? tone3 : i < 4.5 ? tone4 : tone5;
    float angle = xy.y * 3.14159265 / stage.z;
    float displacement = a * sin(angle);
    float dx = x - displacement;
    float radius = tone.w * 0.5;
    float k = 3.14159265 / stage.z;
    float halfWidth = radius * sqrt(1.0 + k * k * (a * a - displacement * displacement));
    float coverage = clamp(0.5 + stage.w * (halfWidth - abs(dx)), 0.0, 1.0);
    if (coverage <= 0.0) return half4(0.0);
    float across = clamp(dx / max(0.5, radius), -1.0, 1.0);
    vec3 color = stringColor(across, xy.y, tone.w, tone.rgb, i < 3.5 ? 1.0 : 0.0);
    return half4(color * coverage, coverage);
  }
`);
  effects.set(notes, shader);
  return shader;
}

type ParallelProps = Pick<
  StringWithVibrationProps,
  "plucks" | "bends" | "pluckLevels" | "volume"
> & {
  shader: SkRuntimeEffect;
  notes: IString[];
  left: number;
  spacing: number;
  bottom: number;
};

function useLane(props: ParallelProps, index: number) {
  const { plucks, bends, pluckLevels, volume, notes } = props;
  return useOscillator({
    active: false,
    plucks,
    bends,
    pluckLevels,
    volume,
    index,
    thickness: notes[index].thickness || 1
  });
}

// Play has no microphone amplitude. Read all six oscillators directly in
// the shader mapper instead of publishing intermediate values per string.
function offset(lane: ReturnType<typeof useLane>, bend: number | undefined) {
  "worklet";
  return (
    bend ||
    (lane.progress.value - 0.5) * 2 * lane.pluckAmplitude.value * lane.width
  );
}

export function ParallelStrings(props: ParallelProps) {
  const { left, spacing, bottom, bends } = props;
  const px = PixelRatio.get();
  const a = useLane(props, 0),
    b = useLane(props, 1),
    c = useLane(props, 2);
  const d = useLane(props, 3),
    e = useLane(props, 4),
    f = useLane(props, 5);
  const uniforms = useDerivedValue(() => {
    const bend = bends?.value;
    return {
      stage: [left, spacing, bottom, px],
      low: [offset(a, bend?.[0]), offset(b, bend?.[1]), offset(c, bend?.[2])],
      high: [offset(d, bend?.[3]), offset(e, bend?.[4]), offset(f, bend?.[5])]
    };
  });
  const tips = useMemo(() => {
    const path = Skia.Path.Make();
    for (let i = 0; i < 6; i++) path.addCircle(left + spacing * i, bottom, 1.5);
    return path;
  }, [left, spacing, bottom]);
  return (
    <>
      <Rect
        x={left - playPathWidth}
        y={0}
        width={spacing * 5 + 2 * playPathWidth}
        height={bottom}
      >
        <Shader source={props.shader} uniforms={uniforms} />
      </Rect>
      <Path path={tips} color="#514033" />
    </>
  );
}
