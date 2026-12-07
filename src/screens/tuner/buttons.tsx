import React, { Dispatch, SetStateAction, useEffect } from "react";
import { LayoutChangeEvent, Pressable, StyleSheet, View } from "react-native";
import MaterialCommunityIcons from "react-native-vector-icons/MaterialCommunityIcons";
import { useTranslation } from "react-i18next";
import Text from "../../components/styled-text";
import { ITunerConfig } from "@/@interfaces";
import { guitarTunings } from "./tunings";
import palette from "../../theme/palette";

const Buttons = ({
  config,
  setConfig,
  tuning,
  onOpenTuning,
  onReady,
  compact = false,
  spectrum = false,
  referencePlaying = false,
  reference = 440,
  onVisualization,
  onCalibration,
  onReference,
  onLayout
}: {
  config: ITunerConfig;
  setConfig: Dispatch<SetStateAction<ITunerConfig>>;
  tuning: string;
  onOpenTuning: () => void;
  onReady?: () => void;
  compact?: boolean;
  spectrum?: boolean;
  referencePlaying?: boolean;
  reference?: number;
  onVisualization?: () => void;
  onCalibration?: () => void;
  onReference?: () => void;
  onLayout?: (event: LayoutChangeEvent) => void;
}) => {
  const { selectedInstrument, autoDetect } = config;
  const { t } = useTranslation();
  useEffect(() => {
    onReady?.();
  }, [selectedInstrument, onReady]);
  const controls =
    selectedInstrument === "guitar"
      ? [
          {
            key: "mode",
            icon: autoDetect ? "waveform" : "hand-back-right-outline",
            label: t("mode"),
            value: t(autoDetect ? "Auto" : "Manual"),
            selected: false,
            accessibilityLabel: `${t("mode")}: ${t(autoDetect ? "Auto" : "Manual")}`,
            onPress: () =>
              setConfig((prev) => ({ ...prev, autoDetect: !prev.autoDetect }))
          },
          {
            key: "tuning",
            icon: "tune-vertical",
            label: t("Tuning"),
            value:
              tuning === "custom"
                ? t("CustomTuning")
                : (guitarTunings[tuning]?.label ??
                  guitarTunings.standard.label),
            selected: false,
            accessibilityLabel: t("GuitarTuning"),
            onPress: onOpenTuning
          }
        ]
      : [
          {
            key: "visualization",
            icon: spectrum ? "chart-bar" : "sine-wave",
            label: t("TunerDisplay"),
            value: t(spectrum ? "TunerSpectrum" : "TunerWave"),
            selected: false,
            accessibilityLabel: t(
              spectrum ? "SignalWaveform" : "SignalSpectrum"
            ),
            onPress: onVisualization
          },
          {
            key: "calibration",
            icon: "tune",
            label: t("TunerCalibration"),
            value: `${reference} Hz`,
            selected: false,
            accessibilityLabel: t("TunerCalibration"),
            onPress: onCalibration
          },
          {
            key: "reference",
            icon: referencePlaying ? "stop" : "volume-high",
            label: t("TunerReference"),
            value: t(referencePlaying ? "Pause" : "TabPlay"),
            selected: referencePlaying,
            accessibilityLabel: t(
              referencePlaying ? "StopReferenceNote" : "PlayReferenceNote"
            ),
            onPress: onReference
          }
        ];
  return (
    <View onLayout={onLayout} style={[styles.panel, compact && styles.compact]}>
      <View style={[styles.modes, compact && styles.compactModes]}>
        {(["guitar", "chromatic"] as const).map((instrument) => {
          const selected = instrument === selectedInstrument;
          return (
            <Pressable
              key={instrument}
              accessibilityRole="tab"
              accessibilityLabel={`${t("SwitchTuner")}: ${t(instrument)}`}
              accessibilityState={{ selected }}
              onPress={() => {
                if (!selected)
                  setConfig((prev) => ({
                    ...prev,
                    selectedInstrument: instrument
                  }));
              }}
              style={({ pressed }) => [
                styles.mode,
                selected && styles.selectedMode,
                pressed && styles.pressed
              ]}
            >
              <MaterialCommunityIcons
                name={instrument === "guitar" ? "guitar-acoustic" : "sine-wave"}
                size={21}
                color={
                  selected ? palette.gold.ink : palette.playPanel.highlight
                }
              />
              <Text
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.8}
                maxFontSizeMultiplier={1.3}
                style={[styles.modeLabel, selected && styles.selectedLabel]}
              >
                {t(instrument)}
              </Text>
            </Pressable>
          );
        })}
      </View>
      <View style={[styles.actions, compact && styles.compactActions]}>
        {controls.map((control) => (
          <Pressable
            key={control.key}
            accessibilityRole="button"
            accessibilityLabel={control.accessibilityLabel}
            accessibilityState={{ selected: control.selected }}
            onPress={control.onPress}
            style={({ pressed }) => [
              styles.control,
              control.selected && styles.activeControl,
              pressed && styles.pressed
            ]}
          >
            <View style={styles.controlTitle}>
              <MaterialCommunityIcons
                name={control.icon}
                size={16}
                color={
                  control.selected ? palette.gold.ink : palette.playPanel.accent
                }
              />
              <Text
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.8}
                maxFontSizeMultiplier={1.3}
                style={[styles.label, control.selected && styles.selectedLabel]}
              >
                {control.label}
              </Text>
            </View>
            <Text
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.8}
              maxFontSizeMultiplier={1.3}
              style={[styles.value, control.selected && styles.selectedLabel]}
            >
              {control.value}
            </Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
};
const styles = StyleSheet.create({
  panel: {
    marginHorizontal: 12,
    marginTop: 8,
    padding: 8,
    gap: 8
  },
  compact: { flexDirection: "row", alignItems: "center" },
  modes: {
    flexDirection: "row",
    gap: 4,
    padding: 3,
    borderRadius: 20,
    backgroundColor: palette.playPanel.background
  },
  compactModes: { flex: 1 },
  mode: {
    flex: 1,
    minWidth: 0,
    minHeight: 44,
    paddingHorizontal: 8,
    borderRadius: 15,
    flexDirection: "row",
    gap: 6,
    alignItems: "center",
    justifyContent: "center"
  },
  selectedMode: { backgroundColor: palette.playPanel.accent },
  modeLabel: {
    flexShrink: 1,
    color: palette.playPanel.highlight,
    fontWeight: "600",
    fontSize: 13
  },
  selectedLabel: { color: palette.gold.ink },
  compactActions: { flex: 1 },
  actions: { flexDirection: "row", gap: 6 },
  control: {
    flex: 1,
    minWidth: 0,
    minHeight: 52,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 6,
    paddingVertical: 6,
    gap: 4,
    borderRadius: 16,
    backgroundColor: palette.playPanel.background
  },
  activeControl: {
    backgroundColor: palette.playPanel.accent
  },
  controlTitle: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4
  },
  label: { flexShrink: 1, fontSize: 10, color: palette.chromatic.muted },
  value: {
    color: palette.playPanel.highlight,
    fontWeight: "600",
    fontSize: 13
  },
  pressed: { opacity: 0.78 }
});
export default Buttons;
