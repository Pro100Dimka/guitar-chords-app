import React, { useEffect, useRef, useState } from "react";
import {
  Pressable,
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
  onEdit
}: {
  onEdit: (draft: Partial<FormValues>, notice?: LocalLyricsError) => void;
}) {
  const { t } = useTranslation();
  const cloudConsent = usePreferences((state) => state.lyricsCloudConsent);
  const cloudAvailable = !!lyricsServiceURL();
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
  const [showCloudDetails, setShowCloudDetails] = useState(false);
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
      const next = await recognizeLocalSong((nextPhase) => {
        selecting.current = nextPhase === "selecting";
        if (request === generation.current) setPhase(nextPhase);
      }, uploadAudio);
      if (request !== generation.current) return;
      if (
        !next.segments.some((segment) => segment.chord !== "N") &&
        !next.lyricWords?.length &&
        !next.tablature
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
  const stage = phase === "selecting" ? 0 : phase === "analyzing" ? 1 : 2;
  const stages = uploadChoice.current ? 3 : 2;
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
          <Text style={s.status}>{t(status)}</Text>
          <View
            accessibilityRole="progressbar"
            accessibilityLabel={t(status)}
            accessibilityValue={{ text: `${stage + 1} / ${stages}` }}
            style={s.stageTrack}
          >
            {Array.from({ length: stages }, (_, index) => (
              <View
                key={index}
                style={[
                  s.stage,
                  index < stage && s.stageDone,
                  index === stage && s.stageActive
                ]}
              />
            ))}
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
  status: { color: palette.glass.ink, fontSize: 15, fontWeight: "600" },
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
