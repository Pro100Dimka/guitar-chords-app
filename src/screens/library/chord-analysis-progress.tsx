import React, { useEffect, useId } from "react";
import {
  ActivityIndicator,
  DeviceEventEmitter,
  Platform,
  StyleSheet,
  View
} from "react-native";
import { useTranslation } from "react-i18next";
import Text from "../../components/styled-text";
import palette from "../../theme/palette";
import MicrophoneStream from "../tuner/MicrophoneStream";
import { Action } from "../song/tools";

export type AnalysisPhase = "selecting" | "analyzing" | "transcribing";
export function listenForAnalysisProgress(
  update: React.Dispatch<React.SetStateAction<number | null>>
) {
  if (Platform.OS !== "ios" && Platform.OS !== "android") return;
  return DeviceEventEmitter.addListener(
    "FreeTuneAnalysisProgress",
    (value: unknown) => {
      if (
        typeof value === "number" &&
        Number.isInteger(value) &&
        value >= 0 &&
        value <= 100
      )
        update((previous) => Math.max(previous ?? 0, value));
    }
  );
}

export function ChordAnalysisProgress({
  phase,
  percent,
  previewOnPC = false,
  onCancel
}: {
  phase: AnalysisPhase;
  percent: number | null;
  previewOnPC?: boolean;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const owner = useId();
  useEffect(() => {
    const key = "local-song-chords:" + owner;
    MicrophoneStream.setKeepAwake(true, key);
    return () => MicrophoneStream.setKeepAwake(false, key);
  }, [owner]);
  const measured =
    phase === "analyzing" && !previewOnPC ? (percent ?? 0) : null;
  const status =
    phase === "selecting"
      ? "LocalChordsPreparingAudio"
      : phase === "transcribing"
        ? "LocalChordsTranscribing"
        : "LocalChordsFindingChords";

  return (
    <View style={s.progress} accessibilityLiveRegion="polite">
      <View style={s.statusRow}>
        <Text style={s.status}>{t(status)}</Text>
        {measured !== null ? (
          <Text style={s.percent}>{measured}%</Text>
        ) : (
          <ActivityIndicator color={palette.playPanel.accent} />
        )}
      </View>
      {measured !== null && (
        <View
          accessibilityRole="progressbar"
          accessibilityLabel={t(status)}
          accessibilityValue={{ min: 0, max: 100, now: measured }}
          style={s.stage}
        >
          <View style={[s.fill, { width: `${measured}%` }]} />
        </View>
      )}
      <Action glass label={t("Cancel")} onPress={onCancel} />
    </View>
  );
}
const s = StyleSheet.create({
  progress: { alignItems: "stretch", gap: 12 },
  statusRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  status: {
    flex: 1,
    color: palette.glass.ink,
    fontSize: 15,
    fontWeight: "600"
  },
  percent: {
    color: palette.finish.highlight,
    fontVariant: ["tabular-nums"],
    fontWeight: "600"
  },
  fill: {
    height: "100%",
    borderRadius: 3,
    backgroundColor: palette.playPanel.accent
  },
  stage: {
    height: 5,
    borderRadius: 3,
    backgroundColor: palette.playPanel.divider
  }
});
