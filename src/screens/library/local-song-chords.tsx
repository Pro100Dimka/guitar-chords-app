import React, { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  AppState,
  Linking,
  Platform,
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
  recognizeLocalSong,
  recognizeDevSong,
  type LocalLyricsError
} from "../../components/local-song-chords";
import palette from "../../theme/palette";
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

export default function LocalSongChords({
  onEdit,
  previewOnPC = false
}: {
  onEdit: (draft: Partial<FormValues>, notice?: LocalLyricsError) => void;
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
  const [error, setError] = useState("");
  const [legal, setLegal] = useState(false);
  const generation = useRef(0);
  const pending = useRef(false);
  const selecting = useRef(false);
  const start = async (uploadAudio = uploadChoice.current) => {
    if (pending.current) return;
    uploadChoice.current = uploadAudio;
    setAwaitingChoice(false);
    pending.current = true;
    const request = ++generation.current;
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
        !next.lyricWords?.length
      ) {
        setError("NoChords");
        return;
      }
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
    } catch (failure) {
      if (request === generation.current) {
        const code = localChordError(failure);
        if (code !== "Cancelled")
          setError(knownErrors.has(code) ? code : "AudioAnalysisFailed");
      }
    } finally {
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
              : Platform.OS === "android"
                ? "LocalChordsAndroidHint"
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
                ? Platform.OS === "android"
                  ? "LocalChordsAndroidSelecting"
                  : "LocalChordsSelecting"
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
  progress: { alignItems: "center", gap: 12, paddingVertical: 20 },
  detail: {
    color: palette.glass.muted,
    fontSize: 14,
    lineHeight: 22,
    marginBottom: 12
  },
  license: {
    color: palette.glass.muted,
    fontSize: 12,
    lineHeight: 18,
    marginBottom: 20
  }
});
