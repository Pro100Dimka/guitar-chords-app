import type { PendingAnalysis } from "../../components/modal-analysis";
import React, { useEffect, useRef, useState } from "react";
import { Pressable, Linking, Platform, StyleSheet, View } from "react-native";
import { TextInput } from "../../components/fields/themed-text-input";
import { useTranslation } from "react-i18next";
import Text from "../../components/styled-text";
import { Action } from "../song/tools";
import {
  ChordAnalysisProgress,
  listenForAnalysisProgress,
  type AnalysisPhase
} from "./chord-analysis-progress";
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
import { modalCopy } from "../../components/modal-consent";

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
  resume,
  previewOnPC = false,
  selectFragment = false
}: {
  onEdit: (draft: Partial<FormValues>, notice?: LocalLyricsError) => void;
  resume?: PendingAnalysis;
  previewOnPC?: boolean;
  selectFragment?: boolean;
}) {
  const { t } = useTranslation();
  const cloudConsent = usePreferences((state) => state.lyricsCloudConsent);
  const modal = usePreferences((state) => state.modalAnalysis);
  const labels = modalCopy();
  const cloudAvailable = !previewOnPC && !!lyricsServiceURL();
  const [phase, setPhase] = useState<AnalysisPhase | null>(null);
  const [awaitingChoice, setAwaitingChoice] = useState(
    !resume &&
      cloudAvailable &&
      (cloudConsent !== LYRICS_CONSENT_VERSION || modal === "ask")
  );
  const uploadChoice = useRef(
    cloudAvailable && cloudConsent === LYRICS_CONSENT_VERSION
  );
  const cloudChoice = useRef(modal === "cloud");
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
  const [initialCloudPercent, setInitialCloudPercent] = useState(
    resume?.percent
  );
  const pending = useRef(false);
  const mounts = useRef({ count: 0 });
  const start = async (
    uploadAudio = uploadChoice.current,
    tryCloud = cloudChoice.current,
    restore?: PendingAnalysis
  ) => {
    if (pending.current) return;
    uploadChoice.current = uploadAudio;
    cloudChoice.current = tryCloud;
    setAwaitingChoice(false);
    pending.current = true;
    const request = ++generation.current;
    setPercent(null);
    setInitialCloudPercent(restore?.percent);
    const progress = previewOnPC
      ? undefined
      : listenForAnalysisProgress(setPercent);
    setError("");
    try {
      const next = await (previewOnPC ? recognizeDevSong : recognizeLocalSong)(
        (nextPhase) => {
          if (request === generation.current) setPhase(nextPhase);
        },
        uploadAudio,
        undefined,
        tryCloud,
        restore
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
      if (request === generation.current) setPhase(null);
    }
  };
  const initialPicker = useRef({ awaitingChoice, start, resume });
  useEffect(() => {
    const session = mounts.current;
    const mount = ++session.count;
    const initial = initialPicker.current;
    if (mount === 1 && !initial.awaitingChoice) {
      if (initial.resume) void initial.start(false, true, initial.resume);
      else void initial.start();
    }
    return () => {
      // Fast Refresh immediately reconnects effects on the same component.
      void Promise.resolve().then(() => {
        if (mount !== session.count) return;
        generation.current = -1;
        if (pending.current) void cancelLocalSong().catch(() => {});
      });
    };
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
  return (
    <>
      {awaitingChoice && (
        <>
          {modal !== "device" && (
            <Text style={s.premium}>{labels.pricing}</Text>
          )}
          <Text style={s.detail}>
            {modal === "device" ? t("LocalChordsCloudSummary") : labels.summary}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: showCloudDetails }}
            onPress={() => setShowCloudDetails(!showCloudDetails)}
            style={s.detailsButton}
          >
            <Text style={s.detailsLabel}>{t("LocalChordsCloudDetails")}</Text>
          </Pressable>
          {showCloudDetails && (
            <Text style={s.detail}>
              {modal === "device"
                ? t("LocalChordsCloudHint")
                : labels.details + " " + labels.lyrics}
            </Text>
          )}
          <Action
            glass
            primary
            label={
              modal === "device"
                ? t("LocalChordsCloudChoose")
                : labels.withLyrics
            }
            onPress={() => {
              usePreferences.getState().update({
                lyricsCloudConsent: LYRICS_CONSENT_VERSION,
                modalAnalysis: modal === "device" ? "device" : "cloud"
              });
              void start(true, modal !== "device");
            }}
          />
          {modal !== "device" && (
            <Action
              glass
              label={labels.tabs}
              onPress={() => {
                usePreferences
                  .getState()
                  .update({ modalAnalysis: "cloud", lyricsCloudConsent: 0 });
                void start(false, true);
              }}
            />
          )}
          <Action
            glass
            label={t("LocalChordsOnDeviceChoose")}
            onPress={() => void start(false, false)}
          />
        </>
      )}
      {phase && (
        <ChordAnalysisProgress
          phase={phase}
          percent={percent}
          initialCloudPercent={initialCloudPercent}
          previewOnPC={previewOnPC}
          onCancel={() => void cancelLocalSong().catch(() => {})}
        />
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
  premium: {
    color: palette.playPanel.highlight,
    fontSize: 14,
    fontWeight: "600"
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
