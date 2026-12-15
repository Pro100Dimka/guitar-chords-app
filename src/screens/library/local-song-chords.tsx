import React, { useEffect, useId, useRef, useState } from "react";
import {
  Pressable,
  AppState,
  DeviceEventEmitter,
  Linking,
  Platform,
  StyleSheet,
  View
} from "react-native";
import { TextInput } from "../../components/fields/themed-text-input";
import { useTranslation } from "react-i18next";
import Text from "../../components/styled-text";
import { Action } from "../song/tools";
import MicrophoneStream from "../tuner/MicrophoneStream";
import type { FormValues } from "../create-song-chords";
import {
  cancelLocalSong,
  localChordDraft,
  localChordError,
  recognizeLocalSong,
  recognizeDevSong,
  type LocalLyricsError,
  type LocalSongChords as LocalSongResult
} from "../../components/local-song-chords";
import palette from "../../theme/palette";
import {
  chordSection,
  parseChordRange,
  type ChordRange
} from "../../components/offline-chord-section";
import { localSongFragment } from "../../components/local-song-fragment";
import { audioTick } from "../../components/score-grid";
import {
  roundTabTick,
  tabNoteDuration,
  tabTickEnd,
  type Tablature
} from "../../components/tablature";
import notices from "../../../assets/offline-chords-notices.json";
import { lyricsServiceURL } from "../../components/song-lyrics-service";
import { LYRICS_CONSENT_VERSION } from "../../components/song-lyrics-service";
import { usePreferences } from "../../components/preferences";

const knownErrors = new Set([
  "MusicPermissionDenied",
  "DevBridgeUnavailable",
  "MusicUnavailable",
  "MusicSongUnavailable",
  "ProtectedSong",
  "AudioTooShort",
  "AudioTooLong",
  "Busy",
  "FileReadTimeout",
  "ChordChartTooLarge",
  "AnalysisUnsupported"
]);

const fragmentTime = (seconds: number) => {
  const centiseconds = Math.round(seconds * 100);
  const minutes = Math.floor(centiseconds / 6000);
  const remainder = ((centiseconds % 6000) / 100).toFixed(2);
  return `${minutes}:${remainder.padStart(5, "0")}`;
};

function overlapsNotes(tab: Tablature, range: ChordRange) {
  // Match localSongFragment's shared clock and half-open crop boundaries.
  const from = Math.max(0, roundTabTick(audioTick(tab, range.start)));
  const to = roundTabTick(audioTick(tab, range.end));
  return (
    from < to &&
    [tab, ...(tab.tracks ?? [])].some(({ notes }) =>
      notes.some(
        (note) =>
          note.tick < to && tabTickEnd(note.tick, tabNoteDuration(note)) > from
      )
    )
  );
}

export default function LocalSongChords({
  onEdit,
  previewOnPC = false,
  selectFragment = false
}: {
  onEdit: (draft: Partial<FormValues>, notice?: LocalLyricsError) => void;
  previewOnPC?: boolean;
  selectFragment?: boolean;
}) {
  const { t } = useTranslation();
  const cloudConsent = usePreferences((state) => state.lyricsCloudConsent);
  const cloudAvailable = !previewOnPC && !!lyricsServiceURL();
  const [phase, setPhase] = useState<
    "selecting" | "analyzing" | "transcribing" | null
  >(null);
  const awakeOwner = `local-song-chords:${useId()}`;
  const keepScreenOn = phase !== null;
  useEffect(() => {
    if (!keepScreenOn) return;
    MicrophoneStream.setKeepAwake(true, awakeOwner);
    return () => MicrophoneStream.setKeepAwake(false, awakeOwner);
  }, [awakeOwner, keepScreenOn]);
  const [awaitingChoice, setAwaitingChoice] = useState(
    cloudAvailable && cloudConsent !== LYRICS_CONSENT_VERSION
  );
  const uploadChoice = useRef(
    cloudAvailable && cloudConsent === LYRICS_CONSENT_VERSION
  );
  const [error, setError] = useState("");
  const [result, setResult] = useState<LocalSongResult | null>(null);
  const [startText, setStartText] = useState("0:00");
  const [endText, setEndText] = useState("");
  const range = result && parseChordRange(startText, endText, result.duration);
  const section = result && range && chordSection(result, range);
  const selectedChords = section
    ? section.rows.flatMap((row) =>
        row.kind === "chord" && row.chord !== "N" ? [row.chord] : []
      )
    : [];
  const selectionHasWords =
    range &&
    result?.lyricWords?.some(
      (word) => word.start < range.end && word.end > range.start
    );
  const canOpen = !!(
    range &&
    (selectedChords.length ||
      selectionHasWords ||
      (result?.tablature && overlapsNotes(result.tablature, range)))
  );
  const editDraft = (next: LocalSongResult) =>
    onEdit(
      localChordDraft(
        next,
        t("LocalChordsUntitled"),
        t("LocalChordsPart"),
        t("LocalChordsIntro"),
        {
          verse: t("SongSectionVerse"),
          chorus: t("SongSectionChorus"),
          interlude: t("SongSectionInterlude"),
          outro: t("SongSectionOutro")
        }
      ),
      next.lyricsError
    );
  const [legal, setLegal] = useState(false);
  const [showCloudDetails, setShowCloudDetails] = useState(false);
  const generation = useRef(0);
  const [percent, setPercent] = useState<number | null>(null);
  const pending = useRef(false);
  const selecting = useRef(false);
  const start = async (uploadAudio = uploadChoice.current) => {
    if (pending.current) return;
    uploadChoice.current = uploadAudio;
    setAwaitingChoice(false);
    pending.current = true;
    const request = ++generation.current;
    setPercent(null);
    const progress =
      !previewOnPC && (Platform.OS === "android" || Platform.OS === "ios")
        ? DeviceEventEmitter.addListener(
            "FreeTuneAnalysisProgress",
            (value: unknown) => {
              if (
                request === generation.current &&
                typeof value === "number" &&
                Number.isInteger(value) &&
                value >= 0 &&
                value <= 100
              )
                setPercent((previous) => Math.max(previous ?? 0, value));
            }
          )
        : undefined;
    setError("");
    try {
      const next = await (previewOnPC ? recognizeDevSong : recognizeLocalSong)(
        (nextPhase) => {
          selecting.current = nextPhase === "selecting";
          if (request === generation.current) setPhase(nextPhase);
        },
        uploadAudio
      );
      if (request !== generation.current) return;
      if (
        !next.segments.some((segment) => segment.chord !== "N") &&
        !next.lyricWords?.length &&
        !next.tablature
      ) {
        setError("NoChords");
        return;
      }
      if (selectFragment) {
        setStartText("0:00");
        setEndText(fragmentTime(next.duration));
        setResult(next);
      } else editDraft(next);
    } catch (failure) {
      if (request === generation.current) {
        const code = localChordError(failure);
        if (code !== "Cancelled")
          setError(knownErrors.has(code) ? code : "AudioAnalysisFailed");
      }
    } finally {
      progress?.remove();
      pending.current = false;
      selecting.current = false;
      if (request === generation.current) setPhase(null);
    }
  };
  const initialPicker = useRef({ awaitingChoice, start });
  useEffect(() => {
    if (!initialPicker.current.awaitingChoice)
      void initialPicker.current.start();
    const listener = AppState.addEventListener("change", (state) => {
      if (
        state === "background" &&
        pending.current &&
        !(Platform.OS === "android" && selecting.current)
      )
        void cancelLocalSong().catch(() => {});
    });
    return () => {
      generation.current = -1;
      listener.remove();
      void cancelLocalSong().catch(() => {});
    };
    // One picker request per opening; translation updates must not reopen it.
  }, []);

  if (result)
    return (
      <>
        <Text style={s.detail}>{t("LocalChordsFragmentRange")}</Text>
        <View style={s.rangeRow}>
          {(
            [
              ["LocalChordsFragmentStart", startText, setStartText],
              ["LocalChordsFragmentEnd", endText, setEndText]
            ] as const
          ).map(([label, value, onChangeText]) => (
            <View key={label} style={s.rangeField}>
              <Text style={s.rangeLabel}>{t(label)}</Text>
              <TextInput
                accessibilityLabel={t(label)}
                value={value}
                onChangeText={(text) => {
                  setError("");
                  onChangeText(text);
                }}
                autoCorrect={false}
                style={s.rangeInput}
                maxLength={14}
              />
            </View>
          ))}
        </View>
        <Text
          style={s.detail}
          accessibilityLiveRegion="polite"
          numberOfLines={2}
        >
          {!range
            ? t("LocalChordsFragmentInvalid", {
                duration: fragmentTime(result.duration)
              })
            : selectedChords.length
              ? selectedChords.slice(0, 12).join(" · ") +
                (selectedChords.length > 12 ? " …" : "")
              : t("LocalChordsNoChords")}
        </Text>
        {!!error && (
          <Text accessibilityRole="alert" style={s.detail}>
            {t(`LocalChordsError_${error}`)}
          </Text>
        )}
        <Action
          glass
          primary
          label={t("LocalChordsFragmentOpen")}
          disabled={!canOpen}
          onPress={() => {
            if (!range || !canOpen) return;
            try {
              editDraft(localSongFragment(result, range));
            } catch (failure) {
              const code = localChordError(failure);
              setError(knownErrors.has(code) ? code : "AudioAnalysisFailed");
            }
          }}
        />
      </>
    );
  if (legal)
    return (
      <>
        <Action glass label={t("Back")} onPress={() => setLegal(false)} />
        {notices.components.map((component) => (
          <Text key={component.id} style={s.detail}>
            {component.name} · {component.license}
          </Text>
        ))}
        {notices.documents.map((document) => (
          <Text key={document.sha256} style={s.license}>
            {document.text}
          </Text>
        ))}
      </>
    );
  const stage = phase === "selecting" ? 0 : phase === "analyzing" ? 1 : 2;
  const stages = uploadChoice.current ? 3 : 2;
  const measured = phase === "analyzing" ? percent : null;
  const status =
    phase === "selecting"
      ? "LocalChordsPreparingAudio"
      : phase === "transcribing"
        ? "LocalChordsTranscribing"
        : "LocalChordsFindingChords";
  return (
    <>
      {awaitingChoice && (
        <>
          <Text style={s.detail}>{t("LocalChordsCloudSummary")}</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: showCloudDetails }}
            onPress={() => setShowCloudDetails(!showCloudDetails)}
            style={s.detailsButton}
          >
            <Text style={s.detailsLabel}>{t("LocalChordsCloudDetails")}</Text>
          </Pressable>
          {showCloudDetails && (
            <Text style={s.detail}>{t("LocalChordsCloudHint")}</Text>
          )}
          <Action
            glass
            primary
            label={t("LocalChordsCloudChoose")}
            onPress={() => {
              usePreferences
                .getState()
                .update({ lyricsCloudConsent: LYRICS_CONSENT_VERSION });
              void start(true);
            }}
          />
          <Action
            glass
            label={t("LocalChordsOnDeviceChoose")}
            onPress={() => void start(false)}
          />
        </>
      )}
      {phase && (
        <View style={s.progress} accessibilityLiveRegion="polite">
          <View style={s.statusRow}>
            <Text style={s.status}>{t(status)}</Text>
            {measured !== null && <Text style={s.percent}>{measured}%</Text>}
          </View>
          <View
            accessibilityRole="progressbar"
            accessibilityLabel={t(status)}
            accessibilityValue={
              measured === null
                ? { text: `${stage + 1} / ${stages}` }
                : { min: 0, max: 100, now: measured }
            }
            style={s.stageTrack}
          >
            {measured !== null ? (
              <View style={s.stage}>
                <View style={[s.fill, { width: `${measured}%` }]} />
              </View>
            ) : (
              Array.from({ length: stages }, (_, index) => (
                <View
                  key={index}
                  style={[
                    s.stage,
                    index < stage && s.stageDone,
                    index === stage && s.stageActive
                  ]}
                />
              ))
            )}
          </View>
          <Action
            glass
            label={t("Cancel")}
            onPress={() => void cancelLocalSong().catch(() => {})}
          />
        </View>
      )}
      {!!error && (
        <Text accessibilityRole="alert" style={s.detail}>
          {t(
            error === "NoChords"
              ? "LocalChordsNoChords"
              : `LocalChordsError_${error}`
          )}
        </Text>
      )}
      {error === "MusicPermissionDenied" && (
        <Action
          glass
          label={t("settings")}
          onPress={() => void Linking.openSettings().catch(() => {})}
        />
      )}
      {!phase && !awaitingChoice && (
        <Action
          glass
          label={t(
            Platform.OS === "android"
              ? "LocalChordsAndroidChoose"
              : "LocalChordsChoose"
          )}
          onPress={() => void start()}
        />
      )}
      {!phase && (
        <Action
          glass
          compact
          label={t("LocalChordsLicenses")}
          onPress={() => setLegal(true)}
        />
      )}
    </>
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
  stageTrack: { flexDirection: "row", gap: 5 },
  stage: {
    flex: 1,
    height: 5,
    borderRadius: 3,
    backgroundColor: palette.playPanel.divider
  },
  stageDone: { backgroundColor: palette.playPanel.accent },
  stageActive: { backgroundColor: palette.finish.highlight },
  detailsButton: {
    minHeight: 40,
    justifyContent: "center",
    alignSelf: "flex-start"
  },
  detailsLabel: { color: palette.playPanel.highlight, fontSize: 14 },
  rangeRow: { flexDirection: "row", gap: 10, marginBottom: 12 },
  rangeField: { flex: 1 },
  rangeLabel: { color: palette.glass.muted, marginBottom: 4 },
  rangeInput: {
    color: palette.glass.ink,
    backgroundColor: palette.playPanel.surface,
    borderColor: palette.glass.edge,
    borderWidth: 1,
    borderRadius: 12,
    minHeight: 44,
    paddingHorizontal: 12
  },
  detail: {
    color: palette.glass.muted,
    fontSize: 14,
    lineHeight: 21
  },
  license: {
    color: palette.glass.muted,
    fontSize: 12,
    lineHeight: 18,
    marginBottom: 20
  }
});
