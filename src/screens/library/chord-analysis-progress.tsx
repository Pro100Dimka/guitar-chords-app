import React, { useEffect, useId, useState } from "react";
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

import { modalCopy } from "../../components/modal-consent";
import type { CloudPhase } from "../../components/modal-analysis";

export type AnalysisPhase =
  | "selecting"
  | "analyzing"
  | "transcribing"
  | CloudPhase;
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
  initialCloudPercent = 0,
  previewOnPC = false,
  onCancel
}: {
  phase: AnalysisPhase;
  percent: number | null;
  initialCloudPercent?: number;
  previewOnPC?: boolean;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const owner = useId();
  const [sent, setSent] = useState(0);
  const [processed, setProcessed] = useState(initialCloudPercent);
  useEffect(() => {
    if (phase !== "cloud") return;
    setProcessed(initialCloudPercent);
    const progress = DeviceEventEmitter.addListener(
      "FreeTuneCloudProgress",
      (value: number) => {
        setProcessed((previous) => Math.max(previous, value));
      }
    );
    return () => progress.remove();
  }, [phase, initialCloudPercent]);
  useEffect(() => {
    if (phase !== "uploading") return;
    setSent(0);
    const progress = DeviceEventEmitter.addListener(
      "FreeTuneUploadProgress",
      setSent
    );
    return () => progress.remove();
  }, [phase]);
  useEffect(() => {
    const key = "local-song-chords:" + owner;
    MicrophoneStream.setKeepAwake(true, key);
    return () => MicrophoneStream.setKeepAwake(false, key);
  }, [owner]);
  const measured =
    phase === "uploading"
      ? sent < 100
        ? sent
        : null
      : phase === "cloud"
        ? processed
        : phase === "analyzing" && !previewOnPC
          ? (percent ?? 0)
          : null;
  const status =
    phase === "selecting"
      ? "LocalChordsPreparingAudio"
      : phase === "transcribing"
        ? "LocalChordsTranscribing"
        : "LocalChordsFindingChords";

  const caption =
    phase === "uploading" || phase === "verifying" || phase === "searching"
      ? modalCopy()[phase] + " · Premium"
      : phase === "cloud"
        ? t(status) + " · Premium"
        : t(status);
  return (
    <View style={s.progress} accessibilityLiveRegion="polite">
      <View style={s.statusRow}>
        <Text style={s.status}>{caption}</Text>
        {measured !== null ? (
          <Text style={s.percent}>{measured}%</Text>
        ) : (
          <ActivityIndicator color={palette.playPanel.accent} />
        )}
      </View>
      {measured !== null && (
        <View
          accessibilityRole="progressbar"
          accessibilityLabel={caption}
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
