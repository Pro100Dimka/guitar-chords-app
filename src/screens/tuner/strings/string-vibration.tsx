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
  Circle,
  Path,
  Shader,
  Skia,
  usePathInterpolation
} from "@shopify/react-native-skia";
import { FC, memo, useEffect, useMemo } from "react";
import { StringWithVibrationProps } from "@/@interfaces";
const effect = Skia.RuntimeEffect.Make(`
  uniform float thickness;
  uniform vec3 baseColor;
  uniform float wound;
  uniform float stringX;
  uniform float topX;
  uniform float top;
  uniform float bottom;
  uniform float amplitude;
  half4 main(vec2 xy) {
    float along = clamp((xy.y - top) / max(1.0, bottom - top), 0.0, 1.0);
    float visibleAlong = clamp((xy.y - max(0.0, top)) / max(1.0, bottom - max(0.0, top)), 0.0, 1.0);
    float center = mix(topX, stringX, along) + amplitude * sin(visibleAlong * 3.14159265);
    float across = clamp((xy.x - center) / max(0.5, thickness * 0.5), -1.0, 1.0);
    float cylinder = sqrt(max(0.0, 1.0 - across * across));
    float coil = 0.5 + 0.5 * sin((xy.y / max(1.2, thickness * 0.65) + across * 0.12) * 6.2831853);
    float groove = pow(coil, 10.0) * wound;
    vec3 color = baseColor * (0.78 + cylinder * 0.28) * (1.0 - groove * 0.22);
    float specular = exp(-pow((across + 0.24) / 0.3, 2.0));
    color += vec3(0.98, 0.97, 0.93) * specular * mix(0.22, 0.16, wound);
    return half4(clamp(color, 0.0, 1.0), 1.0);
  }
`);
const vibrationRange = [0, 1];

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
  const reducedMotion = useReducedMotion();
  const progress = useSharedValue(0);
  const pluckAmplitude = useSharedValue(0);
  const lastPluck = useSharedValue(0);
  const oscillating = useSharedValue(false);
  const oscillationWidth = bends
    ? Math.min(14, 10 + thickness)
    : Math.min(9, 4 + thickness);
  const pathWidth = bends ? Math.max(20, oscillationWidth) : oscillationWidth;
  const paths = useMemo(
    () => [
      getStringPath(x, top, bottom, -pathWidth, topX),
      getStringPath(x, top, bottom, pathWidth, topX)
    ],
    [x, topX, top, bottom, pathWidth]
  );
  useAnimatedReaction(
    () => plucks.value[index] ?? 0,
    (next) => {
      if (next === lastPluck.value) return;
      lastPluck.value = next;
      if (!next) {
        pluckAmplitude.value = 0;
        return;
      }
      pluckAmplitude.value = pluckLevels?.value[index] ?? 1;
      pluckAmplitude.value = withTiming(0, {
        duration: reducedMotion ? 450 : 3000,
        easing: Easing.out(Easing.exp),
        // Functional touch feedback must not disappear when Android disables
        // decorative animations. Reduced motion gets one small settling bend.
        reduceMotion: ReduceMotion.Never
      });
    }
  );
  useAnimatedReaction(
    () => (active && volume.value > 0.003) || pluckAmplitude.value > 0.003,
    (sounding) => {
      if (sounding === oscillating.value) return;
      oscillating.value = sounding;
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
        (reducedMotion ? 0.45 : 1) *
        oscillationWidth) /
        pathWidth
    );
  });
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
