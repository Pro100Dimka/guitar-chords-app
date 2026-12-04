import React, { useMemo } from "react";
import {
  BlurMask,
  Circle,
  Group,
  LinearGradient,
  vec
} from "@shopify/react-native-skia";
import { SharedValue } from "react-native-reanimated";
import { INote } from "@/@interfaces";
import palette from "@/theme/palette";
import CurrentNote from "./note-indicator/current-note";

import { chromaticLayout } from "./chromatic-layout";

export { chromaticLayout } from "./chromatic-layout";

function ChromaticWheel({
  note,
  fill,
  rms,
  signal,
  width,
  height,
  onReady
}: {
  note: SharedValue<INote | null>;
  fill: SharedValue<number>;
  rms: SharedValue<number>;
  signal: SharedValue<number[]>;
  width: number;
  height: number;
  onReady?: () => void;
}) {
  const layout = useMemo(() => chromaticLayout(width, height), [width, height]);
  const cx = layout.hole.x + layout.hole.width / 2;
  const cy = layout.hole.y + layout.hole.height / 2;
  const radius = layout.hole.width / 2;
  return (
    <Group>
      <Circle
        cx={cx}
        cy={cy}
        r={radius + 9}
        color={palette.gold.glow}
        opacity={0.06}
      >
        <BlurMask blur={14} />
      </Circle>
      <Circle cx={cx} cy={cy} r={radius + 13} color={palette.glass.control} />
      <Circle
        cx={cx}
        cy={cy}
        r={radius + 10}
        style="stroke"
        strokeWidth={1}
        color={palette.finish.edge}
      />
      <Circle cx={cx} cy={cy} r={radius + 5} style="stroke" strokeWidth={2}>
        <LinearGradient
          start={vec(cx - radius, cy - radius)}
          end={vec(cx + radius, cy + radius)}
          colors={[
            palette.playPanel.background,
            palette.playPanel.highlight,
            palette.playPanel.edge,
            palette.playPanel.surface,
            palette.playPanel.accent,
            palette.playPanel.edge
          ]}
          positions={[0, 0.17, 0.3, 0.58, 0.8, 1]}
        />
      </Circle>
      <Circle
        cx={cx}
        cy={cy}
        r={radius + 1}
        style="stroke"
        strokeWidth={0.8}
        color={palette.gold.rimLight}
        opacity={0.8}
      />
      {[-1, 1].map((side) => (
        <Group key={side}>
          <Circle
            cx={cx + side * (radius + 5) * 0.66}
            cy={cy + side * (radius + 5) * 0.75}
            r={5}
            color={palette.gold.glow}
            opacity={0.36}
          >
            <BlurMask blur={7} />
          </Circle>
          <Circle
            cx={cx + side * (radius + 5) * 0.66}
            cy={cy + side * (radius + 5) * 0.75}
            r={0.9}
            color={palette.gold.rimLight}
          />
        </Group>
      ))}
      <CurrentNote
        note={note}
        fill={fill}
        rms={rms}
        signal={signal}
        width={width}
        height={height}
        face={layout.hole}
        onReady={onReady}
      />
    </Group>
  );
}

export default React.memo(ChromaticWheel);
