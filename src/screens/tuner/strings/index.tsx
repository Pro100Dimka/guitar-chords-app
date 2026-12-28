// src/screens/tuner/components/strings/index.tsx
import { FC, memo, useEffect, useMemo, useState } from "react";
import {
  Group,
  RoundedRect,
  Paragraph,
  Skia,
  type SkParagraph
} from "@shopify/react-native-skia";
import palette from "../../../theme/palette";
import StringWithVibration, {
  ParallelStrings,
  parallelStringEffect
} from "./string-vibration";
import {
  SharedValue,
  cancelAnimation,
  useAnimatedReaction,
  useDerivedValue,
  useSharedValue,
  withDelay,
  withTiming
} from "react-native-reanimated";
import { runOnJS } from "react-native-worklets";
import { useParagraphBuilder } from "../paragraphs";
import { INote, IString } from "@/@interfaces";
import { guitarLayout, guitarStringSpan } from "../guitar-layout";

export const NOTE_BOX_WIDTH = 50;
const noteBoxRadius = 16;

type TunerProps = BaseProps & {
  showNoteLabels?: true;
  rms: SharedValue<number>;
  note: SharedValue<INote | null>;
  fill: SharedValue<number>;
  fillKey: SharedValue<string>;
  currString: IString | null;
};

type BaseProps = {
  plucks: SharedValue<number[]>;
  bends?: SharedValue<number[]>;
  pluckLevels?: SharedValue<number[]>;
  stringNotes: IString[] | null;
  width: number;
  height: number;
  labelTopInset?: number;
  zoom?: number;
  complete?: boolean;
  onReady?: () => void;
};

type Label = { name: SkParagraph | null; number: SkParagraph | null };
type StringLabel = { normal: Label; active: Label };

type PlayProps = BaseProps & {
  showNoteLabels: false;
  volume: SharedValue<number>;
};
const Strings: FC<TunerProps | PlayProps> = (props) =>
  props.showNoteLabels === false ? (
    <StringStage {...props} />
  ) : (
    <LabelledStrings {...props} />
  );

function LabelledStrings(props: TunerProps) {
  const { stringNotes, rms, note, plucks } = props;
  const { centered, fonts } = useParagraphBuilder();
  const labels = useMemo(
    () =>
      stringNotes?.map((string, index) => {
        const number = String(stringNotes.length - index);
        return {
          normal: {
            name: centered(string.name, 18, 600, palette.finish.highlight),
            number: centered(number, 14, 500, palette.finish.highlight)
          },
          active: {
            name: centered(string.name, 18, 600, palette.gold.ink),
            number: centered(number, 14, 500, palette.gold.ink)
          }
        };
      }),
    [centered, stringNotes]
  );
  const [currentNote, setCurrentNote] = useState<INote | null>(null);
  const microphoneGain = useSharedValue(1);
  useAnimatedReaction(
    () => plucks.value,
    (next, previous) => {
      if (!next.length) {
        microphoneGain.value = 1;
        return;
      }
      if (!next.some((count, index) => count > (previous?.[index] ?? 0)))
        return;
      microphoneGain.value = 0;
      microphoneGain.value = withDelay(3100, withTiming(1, { duration: 100 }));
    }
  );
  const stringVolume = useDerivedValue(() => rms.value * microphoneGain.value);
  useEffect(() => () => cancelAnimation(microphoneGain), [microphoneGain]);
  useAnimatedReaction(
    () => note.value,
    (next, previous) => {
      if (next?.name !== previous?.name || next?.octave !== previous?.octave) {
        runOnJS(setCurrentNote)(next);
      }
    }
  );
  return (
    <StringStage
      {...props}
      volume={stringVolume}
      tuner={{
        curr: props.currString ?? currentNote,
        fill: props.fill,
        fillKey: props.fillKey,
        labels,
        ready: !!fonts
      }}
    />
  );
}

const StringStage: FC<
  BaseProps & {
    volume: SharedValue<number>;
    tuner?: {
      curr: IString | null;
      fill: SharedValue<number>;
      fillKey: SharedValue<string>;
      labels?: StringLabel[];
      ready: boolean;
    };
  }
> = (props) => {
  const {
    volume,
    tuner,
    plucks,
    bends,
    pluckLevels,
    stringNotes,
    width,
    height,
    labelTopInset = 0,
    zoom,
    complete = false,
    onReady
  } = props;
  const ready = tuner?.ready ?? true;
  useEffect(() => {
    if (ready && stringNotes?.length) onReady?.();
  }, [ready, stringNotes, onReady]);
  const frame = useMemo(
    () => guitarLayout(width, height, zoom, complete),
    [width, height, zoom, complete]
  );
  const {
    stringLeft,
    stringWidth,
    stringBottom: bottom,
    stringTop: nutY,
    stringTopLeft,
    stringTopWidth
  } = frame;
  const boxTop = complete
    ? Math.max(15 + labelTopInset, nutY + 8)
    : 15 + labelTopInset;
  const labelSpan = guitarStringSpan(frame, boxTop);
  const showLabels = tuner && (!complete || labelSpan.width >= 150);
  const boxWidth = Math.min(NOTE_BOX_WIDTH, labelSpan.width / 5 - 4);
  const stringClip = useMemo(() => {
    if (!showLabels) return undefined;
    const path = Skia.Path.Make();
    path.addRect({ x: 0, y: 0, width, height: boxTop });
    path.addRect({
      x: 0,
      y: boxTop + 50,
      width,
      height: Math.max(0, bottom - boxTop - 50 + 12)
    });
    return path;
  }, [width, showLabels, boxTop, bottom]);
  if (!stringNotes) return null;
  const spacing = stringWidth / Math.max(1, stringNotes.length - 1);
  // Allow 16 points of bend and 3 for the stroke and its antialiased edge
  // on each side. Shorter strings have steeper slopes and need wider edges.
  const shader =
    !tuner &&
    bends &&
    !complete &&
    stringNotes.length === 6 &&
    spacing >= 38 &&
    bottom >= 100 &&
    stringNotes.every((note) => (note.thickness || 1) <= 4)
      ? parallelStringEffect(stringNotes)
      : null;
  if (shader)
    return (
      <ParallelStrings
        shader={shader}
        notes={stringNotes}
        left={stringLeft}
        spacing={spacing}
        bottom={bottom}
        plucks={plucks}
        bends={bends}
        pluckLevels={pluckLevels}
        volume={volume}
      />
    );
  return (
    <Group>
      {stringNotes.map((s, i) => {
        const x = stringLeft + spacing * i;
        const topX = stringTopLeft + (stringTopWidth / 5) * i;
        const labelX = labelSpan.left + (labelSpan.width / 5) * i;
        const curr = tuner?.curr;
        const active = s.name === curr?.name && s.octave === curr?.octave;
        const label = tuner?.labels?.[i][active ? "active" : "normal"];
        return (
          <Group key={i}>
            <Group clip={stringClip}>
              <StringWithVibration
                x={x}
                topX={topX}
                top={nutY}
                bottom={bottom}
                thickness={
                  (s.thickness || 1) *
                  (complete ? Math.max(0.3, frame.stringWidth / 267) : 1)
                }
                baseColor={s.baseColor || [0, 0, 0]}
                active={active}
                volume={volume}
                plucks={plucks}
                bends={bends}
                pluckLevels={pluckLevels}
                index={i}
              />
            </Group>

            {showLabels && (
              <Group>
                <RoundedRect
                  x={labelX - boxWidth / 2}
                  y={boxTop}
                  width={boxWidth}
                  height={50}
                  r={noteBoxRadius}
                  color={
                    active
                      ? palette.playPanel.accent
                      : palette.playPanel.background
                  }
                />
                <StringFill
                  x={labelX - boxWidth / 2}
                  y={boxTop}
                  width={boxWidth}
                  noteKey={`${s.name}${s.octave}`}
                  fill={tuner.fill}
                  fillKey={tuner.fillKey}
                />
                <Paragraph
                  x={labelX - boxWidth / 2}
                  y={boxTop + 5}
                  width={boxWidth}
                  paragraph={label?.name ?? null}
                />

                <Paragraph
                  x={labelX - boxWidth / 2}
                  y={boxTop + 30}
                  width={boxWidth}
                  paragraph={label?.number ?? null}
                />
              </Group>
            )}
          </Group>
        );
      })}
    </Group>
  );
};

function StringFill({
  x,
  y,
  width,
  noteKey,
  fill,
  fillKey
}: {
  x: number;
  y: number;
  width: number;
  noteKey: string;
  fill: SharedValue<number>;
  fillKey: SharedValue<string>;
}) {
  const clip = useDerivedValue(() => {
    const progress = fillKey.value === noteKey ? fill.value : 0;
    return { x, y: y + 50 * (1 - progress), width, height: 50 * progress };
  });
  return (
    <Group clip={clip}>
      <RoundedRect
        x={x}
        y={y}
        width={width}
        height={50}
        r={noteBoxRadius}
        color={palette.guitarDial.tuned}
        opacity={0.78}
      />
    </Group>
  );
}
export default memo(Strings);
