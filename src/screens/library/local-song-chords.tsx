import React, { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  AppState,
  Linking,
  StyleSheet,
  View
} from "react-native";
import { useTranslation } from "react-i18next";
import Text from "../../components/styled-text";
import { Action } from "../song/tools";
import type { FormValues } from "../create-song-chords";
import {
  cancelLocalSong,
  localChordDraft,
  localChordError,
  localChordTime,
  recognizeLocalSong,
  recognizeDevSong,
  type LocalSongChords as Result
} from "../../components/local-song-chords";
import palette from "../../theme/palette";
import notices from "../../../assets/offline-chords-notices.json";
import { allRhythms } from "../../components/accompaniment-patterns";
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

export default function LocalSongChords({
  onEdit,
  previewOnPC = false
}: {
  onEdit: (draft: Partial<FormValues>) => void;
  previewOnPC?: boolean;
}) {
  const { t } = useTranslation();
  const cloudConsent = usePreferences((state) => state.lyricsCloudConsent);
  const cloudAvailable = !previewOnPC && !!lyricsServiceURL();
  const [phase, setPhase] = useState<
    "selecting" | "analyzing" | "transcribing" | null
  >(null);
  const [awaitingChoice, setAwaitingChoice] = useState(
    cloudAvailable && cloudConsent !== LYRICS_CONSENT_VERSION
  );
  const uploadChoice = useRef(
    cloudAvailable && cloudConsent === LYRICS_CONSENT_VERSION
  );
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState("");
  const [legal, setLegal] = useState(false);
  const [useObserved, setUseObserved] = useState(false);
  const generation = useRef(0);
  const pending = useRef(false);
  const start = async (uploadAudio = uploadChoice.current) => {
    if (pending.current) return;
    uploadChoice.current = uploadAudio;
    setAwaitingChoice(false);
    pending.current = true;
    const request = ++generation.current;
    setError("");
    setResult(null);
    setUseObserved(false);
    try {
      const next = await (previewOnPC ? recognizeDevSong : recognizeLocalSong)(
        (nextPhase) => {
          if (request === generation.current) setPhase(nextPhase);
        },
        uploadAudio
      );
      if (request === generation.current) setResult(next);
    } catch (failure) {
      if (request === generation.current) {
        const code = localChordError(failure);
        if (code !== "Cancelled")
          setError(knownErrors.has(code) ? code : "AudioAnalysisFailed");
      }
    } finally {
      pending.current = false;
      if (request === generation.current) setPhase(null);
    }
  };
  const initialPicker = useRef({ awaitingChoice, start });
  useEffect(() => {
    if (!initialPicker.current.awaitingChoice)
      void initialPicker.current.start();
    const listener = AppState.addEventListener("change", (state) => {
      if (state === "background" && pending.current)
        void cancelLocalSong().catch(() => {});
    });
    return () => {
      generation.current = -1;
      listener.remove();
      void cancelLocalSong().catch(() => {});
    };
    // One picker request per opening; translation updates must not reopen it.
  }, []);

  const visibleSegments =
    (useObserved ? result?.observedSegments : result?.segments) ?? [];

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
      <Text style={s.detail}>
        {t(
          previewOnPC
            ? "LocalChordsDevHint"
            : uploadChoice.current || awaitingChoice
              ? "LocalChordsCloudHint"
              : "LocalChordsHint"
        )}
      </Text>
      {awaitingChoice && (
        <>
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
        </>
      )}
      {phase && (
        <View style={s.progress} accessibilityLiveRegion="polite">
          <ActivityIndicator color={palette.glass.accent} size="large" />
          <Text style={s.detail}>
            {t(
              phase === "selecting"
                ? "LocalChordsSelecting"
                : phase === "transcribing"
                  ? "LocalChordsTranscribing"
                  : "LocalChordsAnalyzing"
            )}
          </Text>
          <Action
            glass
            label={t("Cancel")}
            onPress={() => void cancelLocalSong().catch(() => {})}
          />
        </View>
      )}
      {!!error && (
        <Text accessibilityRole="alert" style={s.detail}>
          {t(`LocalChordsError_${error}`)}
        </Text>
      )}
      {error === "MusicPermissionDenied" && (
        <Action
          glass
          label={t("Settings")}
          onPress={() => void Linking.openSettings().catch(() => {})}
        />
      )}
      {result && (
        <>
          <Text style={s.title}>
            {result.title || t("LocalChordsUntitled")}
          </Text>
          {!!result.artist && <Text style={s.detail}>{result.artist}</Text>}
          <Text style={s.detail}>{t("LocalChordsReview")}</Text>
          {!!result.lyricsError && (
            <Text accessibilityRole="alert" style={s.detail}>
              {t(result.lyricsError)}
            </Text>
          )}
          {!!result.lyricWords?.length && (
            <>
              <Text style={s.detail}>{t("LocalChordsLyricsDraft")}</Text>
              <Text style={s.detail}>
                {result.lyricWords
                  .slice(0, 60)
                  .map((word) => word.word.trim())
                  .join(" ")}
                {result.lyricWords.length > 60 ? "…" : ""}
              </Text>
            </>
          )}
          {!!result.accompaniment && (
            <>
              <Text style={s.detail}>
                {t("LocalChordsAccompaniment", {
                  tempo: result.accompaniment.tempo
                })}
              </Text>
              {result.accompaniment.sections.map((part, index) => (
                <View key={index} style={s.row}>
                  <Text style={s.chord}>
                    {t(allRhythms.find((p) => p.id === part.preset)!.title)}
                  </Text>
                  <Text style={s.time}>
                    {localChordTime(part.start)}–{localChordTime(part.end)}
                  </Text>
                </View>
              ))}
            </>
          )}
          {!!result.observedSegments && (
            <>
              <Text style={s.detail}>
                {t("LocalChordsTheoryHint", { key: result.key })}
              </Text>
              <Action
                glass
                compact
                label={t(
                  useObserved
                    ? "LocalChordsUseTheory"
                    : "LocalChordsUseObserved"
                )}
                onPress={() => setUseObserved((value) => !value)}
              />
            </>
          )}
          {visibleSegments.slice(0, 24).map((segment, index) => (
            <View key={index} style={s.row}>
              <Text style={s.chord}>
                {segment.chord === "N"
                  ? t("LocalChordsUnknown")
                  : segment.chord + (segment.theoryAdjusted ? " *" : "")}
              </Text>
              <Text style={s.time}>
                {localChordTime(segment.start)}–{localChordTime(segment.end)}
              </Text>
            </View>
          ))}
          {visibleSegments.length > 24 && (
            <Text style={s.detail}>{t("LocalChordsPreviewLimit")}</Text>
          )}
          {!visibleSegments.some((segment) => segment.chord !== "N") &&
          !result.lyricWords?.length ? (
            <Text style={s.detail}>{t("LocalChordsNoChords")}</Text>
          ) : (
            <Action
              glass
              primary
              label={t("LocalChordsEdit")}
              onPress={() => {
                try {
                  onEdit(
                    localChordDraft(
                      { ...result, segments: visibleSegments },
                      t("LocalChordsUntitled"),
                      t("LocalChordsUnknown"),
                      t("LocalChordsPart")
                    )
                  );
                } catch {
                  setError("ChordChartTooLarge");
                }
              }}
            />
          )}
        </>
      )}
      {!phase && !awaitingChoice && (
        <Action
          glass
          label={t("LocalChordsChoose")}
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
  progress: { alignItems: "center", gap: 12, paddingVertical: 20 },
  detail: {
    color: palette.glass.muted,
    fontSize: 14,
    lineHeight: 22,
    marginBottom: 12
  },
  title: {
    color: palette.glass.ink,
    fontSize: 22,
    fontWeight: "600",
    marginBottom: 6
  },
  row: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 12,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: palette.glass.surfaceEdge
  },
  chord: { color: palette.glass.accent, fontSize: 19, flexShrink: 1 },
  time: {
    color: palette.glass.muted,
    fontSize: 13,
    fontVariant: ["tabular-nums"]
  },
  license: {
    color: palette.glass.muted,
    fontSize: 12,
    lineHeight: 18,
    marginBottom: 20
  }
});
