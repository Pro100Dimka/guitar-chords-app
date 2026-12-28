import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AccessibilityInfo,
  Animated,
  AppState,
  Image,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  useWindowDimensions
} from "react-native";
import {
  RouteProp,
  useFocusEffect,
  useNavigation,
  useRoute
} from "@react-navigation/native";
import { useTranslation } from "react-i18next";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import LinearGradient from "react-native-linear-gradient";
import MaterialCommunityIcons from "react-native-vector-icons/MaterialCommunityIcons";
import Text from "../../components/styled-text";
import { usePreferences } from "../../components/preferences";
import palette from "../../theme/palette";
import type { NavigationProp, RootStackParamList } from "../../router";
import type { FormValues } from "../create-song-chords";
import {
  cancelRecognition,
  consumeRecognitionResult,
  recognizeSong,
  requestQuickSettingsTile,
  RecognizedSong
} from "../../components/song-autofill/recognition";
import { Action } from "../song/tools";
import {
  ChordAnalysisProgress,
  listenForAnalysisProgress,
  type AnalysisPhase
} from "../library/chord-analysis-progress";
import {
  fileCanceled,
  readRemoteSongCover
} from "../../components/library-files";
import initialValues from "../create-song-chords/formik/initial-values";
import {
  localChordDraft,
  recognizeCatalogSong,
  recognizeMatchedLocalSong
} from "../../components/local-song-chords";
import { analyzeOnlineRecording } from "../../components/song-autofill/online-recording";

export default function RecognizeSong() {
  const insets = useSafeAreaInsets();
  const { params } = useRoute<RouteProp<RootStackParamList, "recognizeSong">>();
  const mode =
    ({ auto: "auto", mic: "mic", playback: "auto", result: "result" } as const)[
      params?.mode ?? "auto"
    ] ?? "auto";
  const autoStart =
    params?.autoStart === true &&
    ["auto", "mic", "playback", "result"].includes(params.mode);
  const launchRequest = `${mode}:${params?.requestId ?? "initial"}`;
  const supportsControl =
    Platform.OS === "ios" && parseInt(String(Platform.Version), 10) >= 18;
  const [tipRequest, setTipRequest] = useState<string>();
  const [expanded, setExpanded] = useState(false);
  const showTip = supportsControl && tipRequest === launchRequest;
  useEffect(() => {
    if (!supportsControl || (!params?.fromLibrary && mode !== "result")) return;
    const prefs = usePreferences.getState();
    if (prefs.controlCenterTipSeen) return;
    // A result delivered by the system control means it's already in use.
    if (mode !== "result") setTipRequest(launchRequest);
    prefs.update({ controlCenterTipSeen: true });
  }, [launchRequest, mode, params?.fromLibrary, supportsControl]);
  const handledLaunch = useRef<string | undefined>(undefined);
  const launch = useRef({
    autoStart,
    launchRequest,
    requestId: params?.requestId
  });
  launch.current = { autoStart, launchRequest, requestId: params?.requestId };
  const focused = useRef(false);
  const navigation = useNavigation<NavigationProp>();
  const { t } = useTranslation();
  const { width, height } = useWindowDimensions();
  const size = Math.min(220, width - 100, height < 500 ? 140 : 220);
  const [phase, setPhase] = useState<AnalysisPhase>("selecting");
  const [percent, setPercent] = useState<number | null>(null);
  const [stopping, setStopping] = useState(false);
  const cancellation = useRef<Promise<void> | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [found, setFound] = useState<RecognizedSong | null>(null);
  const [retrySong, setRetrySong] = useState<RecognizedSong | null>(null);
  const [tileMessage, setTileMessage] = useState("");
  const [draft, setDraft] = useState<FormValues | null>(null);
  const draftReady = useRef(false);
  const generation = useRef(0);
  const running = useRef(false);
  const identifiedSong = useRef(false);
  const awaitingMicStart = useRef(false);
  const controller = useRef<AbortController | null>(null);
  const [pulse] = useState(() => new Animated.Value(0));
  const [reduceMotion, setReduceMotion] = useState(false);
  const [foreground, setForeground] = useState(
    () => AppState.currentState === "active"
  );
  const stop = useCallback(() => {
    if (cancellation.current) return cancellation.current;
    generation.current++;
    awaitingMicStart.current = false;
    running.current = true;
    controller.current?.abort();
    if (mounted.current) {
      if (!draftReady.current) setFound(null);
      setBusy(true);
      setStopping(true);
      setMessage(t("AutofillStopping"));
    }
    const complete = cancelRecognition()
      .catch(() => undefined)
      .finally(() => {
        cancellation.current = null;
        running.current = false;
        if (mounted.current) {
          setBusy(false);
          setStopping(false);
          setMessage(t("AutofillSearchCancelled"));
        }
      });
    cancellation.current = complete;
    return complete;
  }, [t]);
  useEffect(() => {
    void AccessibilityInfo.isReduceMotionEnabled()
      .catch(() => true)
      .then(setReduceMotion);
    const subscription = AccessibilityInfo.addEventListener(
      "reduceMotionChanged",
      setReduceMotion
    );
    return () => subscription.remove();
  }, []);
  const showPulse = busy && !found && foreground && !reduceMotion;
  useEffect(() => {
    if (!showPulse) return;
    const animation = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, {
          toValue: 1,
          duration: 1200,
          useNativeDriver: true
        }),
        Animated.timing(pulse, {
          toValue: 0,
          duration: 1200,
          useNativeDriver: true
        })
      ])
    );
    animation.start();
    return () => {
      animation.stop();
      pulse.setValue(0);
    };
  }, [pulse, showPulse]);
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      setForeground(state === "active");
      if (
        state === "background" &&
        running.current &&
        !identifiedSong.current &&
        !awaitingMicStart.current
      ) {
        stop();
      }
    });
    return () => subscription.remove();
  }, [stop]);
  const start = useCallback(
    async (identified?: RecognizedSong) => {
      if (running.current) return;
      identifiedSong.current = false;
      running.current = true;
      const request = ++generation.current;
      const abort = new AbortController();
      controller.current = abort;
      setBusy(true);
      setFound(null);
      setRetrySong(null);
      setPhase("selecting");
      setPercent(null);
      setDraft(null);
      draftReady.current = false;
      setMessage(
        t(
          identified
            ? "LocalChordsPreparingAudio"
            : {
                auto: "AutofillListening",
                mic: "AutofillListening",
                result: "LocalChordsPreparingAudio"
              }[mode]
        )
      );
      try {
        awaitingMicStart.current =
          !identified && ["auto", "mic"].includes(mode);
        const captureReady = () => {
          awaitingMicStart.current = false;
        };
        const result =
          identified ??
          (await (mode === "result"
            ? consumeRecognitionResult(launch.current.requestId ?? "")
            : recognizeSong(abort.signal, captureReady)));
        if (request !== generation.current) return;
        if (!result) {
          setMessage(t("AutofillNoAudioMatch"));
          return;
        }
        identifiedSong.current = true;
        setFound(result);
        const progress = listenForAnalysisProgress((value) => {
          if (request === generation.current) setPercent(value);
        });
        try {
          const cloud = await recognizeCatalogSong(
            result,
            setPhase,
            abort.signal
          );
          if (request !== generation.current) return;
          const local =
            cloud ??
            (await recognizeMatchedLocalSong(result, setPhase, abort.signal));
          if (request !== generation.current) return;
          const analysisTask =
            local ?? analyzeOnlineRecording(result, setPhase, abort.signal);
          const [analysis, cover] = await Promise.all([
            analysisTask,
            readRemoteSongCover(result.cover ?? "", abort.signal).catch(
              () => ""
            )
          ]);
          if (request !== generation.current) return;
          if (!analysis) throw new Error("MusicSongUnavailable");
          if (
            !analysis.segments.some((segment) => segment.chord !== "N") &&
            !analysis.lyricWords?.length &&
            !analysis.tablature
          ) {
            setRetrySong(result);
            setMessage(t("LocalChordsNoChords"));
            return;
          }
          const next = {
            ...initialValues,
            ...localChordDraft(
              analysis,
              result.title,
              t("LocalChordsPart"),
              t("LocalChordsIntro"),
              {
                verse: t("SongSectionVerse"),
                chorus: t("SongSectionChorus"),
                interlude: t("SongSectionInterlude"),
                outro: t("SongSectionOutro")
              }
            ),
            cover
          };
          draftReady.current = true;
          setDraft(next);
          setMessage(t("AddSongTapResult"));
          if (["auto", "result"].includes(mode))
            navigation.replace("createSong", {
              draft: next,
              notice: "AddSongChordsNotice"
            });
        } catch (error) {
          if (request !== generation.current) return;
          setRetrySong(result);
          setMessage(
            t(
              error instanceof Error && error.message === "Cancelled"
                ? "AutofillSearchCancelled"
                : "LocalChordsOnlineUnavailable"
            )
          );
        } finally {
          progress?.remove();
        }
      } catch (error) {
        if (request !== generation.current) return;
        if (!draftReady.current) setFound(null);
        const errorMessage =
          error instanceof Error ? error.message : String(error);
        const categories: Record<string, string> = {
          AudioTooShort: "AutofillAudioTooShort",
          FileUnavailable: "AutofillFileUnavailable",
          FileReadTimeout: "AutofillFileReadTimeout",
          NoAudioTrack: "AutofillNoAudioTrack",
          UnsupportedPcmFormat: "AutofillUnsupportedAudio",
          UnsupportedAudio: "AutofillUnsupportedAudio",
          AudioDecodeFailed: "AutofillUnsupportedAudio",
          NetworkError: "AutofillNetworkError",
          ServiceUnavailable: "AutofillServiceUnavailable",
          Busy: "AutofillBusy",
          MicrophonePermissionDenied: "AutofillMicDenied",
          AudioDeviceUnavailable: "AutofillAudioDeviceError",
          MicrophoneReadFailed: "AutofillAudioDeviceError",
          PlaybackCaptureUnavailable: "AutofillPlaybackUnavailable",
          PlaybackCaptureCancelled: "AutofillSearchCancelled",
          PlaybackCaptureTimeout: "AutofillPlaybackTimeout",
          PlaybackAudioUnavailable: "AutofillPlaybackNoAudio",
          PlaybackCaptureFailed: "AutofillPlaybackFailed",
          PlaybackNotificationsDenied: "AutofillPlaybackNotificationsDenied",
          RecognitionResultExpired: "AutofillResultExpired"
        };
        const code =
          typeof error === "object" && error !== null && "code" in error
            ? String(error.code)
            : "";
        const category =
          categories[code] ??
          categories[
            Object.keys(categories).find((key) => errorMessage.includes(key)) ??
              ""
          ];
        const key =
          category ??
          [
            {
              matches:
                fileCanceled(error) || errorMessage.includes("Cancelled"),
              key: "AutofillSearchCancelled"
            },
            {
              matches: errorMessage.includes("RateLimited"),
              key: "AutofillRecognitionRateLimited"
            },
            {
              matches: errorMessage.includes("PermissionDenied"),
              key: "AutofillMicDenied"
            },
            {
              matches: [
                "FileFormatError",
                "FileTooLarge",
                "FileEncodingError"
              ].includes(errorMessage),
              key: errorMessage
            }
          ].find((item) => item.matches)?.key ??
          "AutofillRecognitionError";
        setMessage(t(key));
      } finally {
        if (request === generation.current) {
          awaitingMicStart.current = false;
          running.current = false;
          setBusy(false);
        }
      }
    },
    [mode, navigation, t]
  );
  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      let activeFocus = true;
      const pending = launch.current;
      const shouldStart =
        pending.autoStart && handledLaunch.current !== pending.launchRequest;
      if (shouldStart) {
        handledLaunch.current = pending.launchRequest;
        void (cancellation.current ?? Promise.resolve()).then(() => {
          if (activeFocus) void start();
        });
      }
      return () => {
        activeFocus = false;
        focused.current = false;
        void Promise.resolve().then(() => {
          if (!focused.current) void stop();
        });
      };
    }, [start, stop])
  );
  useEffect(() => {
    if (
      !autoStart ||
      !focused.current ||
      handledLaunch.current === launchRequest
    )
      return;
    handledLaunch.current = launchRequest;
    if (!running.current) void start();
  }, [autoStart, launchRequest, start]);
  return (
    <ScrollView
      contentContainerStyle={[
        styles.content,
        {
          paddingLeft: insets.left + 24,
          paddingRight: insets.right + 24,
          paddingBottom: insets.bottom + 24
        }
      ]}
    >
      {!found && (
        <>
          <Text accessibilityRole="header" style={styles.title}>
            {t("AutofillRecognize")}
          </Text>
          <View style={[styles.orbit, { width: size + 54, height: size + 54 }]}>
            <Animated.View
              pointerEvents="none"
              style={[
                styles.halo,
                {
                  opacity: pulse.interpolate({
                    inputRange: [0, 1],
                    outputRange: [0.15, 0.65]
                  }),
                  transform: [
                    {
                      scale: pulse.interpolate({
                        inputRange: [0, 1],
                        outputRange: [1, 1.12]
                      })
                    }
                  ]
                }
              ]}
            />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t(
                busy ? "AutofillCancelSearch" : "AddSongStart"
              )}
              accessibilityState={{ busy }}
              disabled={stopping}
              onPress={() => {
                if (cancellation.current) return;
                if (busy) {
                  stop();
                } else if (mode === "result") {
                  navigation.replace("recognizeSong", {
                    mode: "auto",
                    autoStart: true,
                    requestId: String(Date.now())
                  });
                } else void start();
              }}
              style={({ pressed }) => [
                styles.disc,
                { width: size, height: size, borderRadius: size / 2 },
                pressed && styles.pressed
              ]}
            >
              <LinearGradient
                colors={palette.finish.goldColors}
                locations={palette.finish.locations}
                style={StyleSheet.absoluteFillObject}
              />
              <View style={styles.innerDisc}>
                <MaterialCommunityIcons
                  name={busy ? "stop" : "microphone"}
                  size={size * 0.3}
                  color={palette.glass.accent}
                />
              </View>
            </Pressable>
          </View>
          <Text accessibilityLiveRegion="polite" style={styles.status}>
            {message || t("AddSongStart")}
          </Text>
          {!busy && (
            <>
              {Platform.OS === "android" && Number(Platform.Version) >= 33 ? (
                <Action
                  label={t("AddSongQuickTile")}
                  icon="view-grid-plus-outline"
                  onPress={() => {
                    void requestQuickSettingsTile().then(
                      (added) =>
                        setTileMessage(
                          t(
                            added
                              ? "AddSongQuickTileAdded"
                              : "AddSongQuickTileHint"
                          )
                        ),
                      () => setTileMessage(t("AddSongQuickTileHint"))
                    );
                  }}
                />
              ) : (
                !(supportsControl && params?.fromLibrary) && (
                  <Text style={styles.hint}>
                    {t(
                      Platform.OS === "ios"
                        ? supportsControl
                          ? "AddSongControlCenterHint"
                          : "AddSongPlaybackIOSHint"
                        : "AddSongQuickTileHint"
                    )}
                  </Text>
                )
              )}
              {!!tileMessage && <Text style={styles.hint}>{tileMessage}</Text>}
            </>
          )}
        </>
      )}
      {found && (
        <Pressable
          accessibilityRole={draft ? "button" : undefined}
          accessibilityLabel={draft ? t("AddSongEditResult") : undefined}
          disabled={!draft || stopping}
          onPress={() => {
            if (!draft) return;
            void stop();
            navigation.navigate("createSong", {
              draft,
              notice: "AddSongChordsNotice"
            });
          }}
          style={({ pressed }) => [styles.result, pressed && styles.pressed]}
        >
          <Image
            source={
              found.cover
                ? { uri: found.cover }
                : require("../../../assets/images/screen-background/gold-splash.webp")
            }
            style={styles.cover}
          />
          <View style={styles.words}>
            <Text style={styles.songTitle}>{found.title}</Text>
            <Text style={styles.artist}>{found.artist}</Text>
            {!!found.album && (
              <Text style={styles.metadata}>{found.album}</Text>
            )}
            {!!found.genre && (
              <Text style={styles.metadata}>{found.genre}</Text>
            )}
            <Text style={styles.source}>Shazam</Text>
          </View>
          {draft && (
            <View style={styles.resultFooter}>
              <MaterialCommunityIcons
                name="pencil-outline"
                size={21}
                color={palette.glass.accent}
              />
              <Text style={styles.status}>{t("Edit")}</Text>
            </View>
          )}
        </Pressable>
      )}
      {found && busy && !stopping && (
        <View style={styles.analysis}>
          <ChordAnalysisProgress
            phase={phase}
            percent={percent}
            onCancel={() => void stop()}
          />
        </View>
      )}
      {found && retrySong && !busy && (
        <>
          <Text accessibilityRole="alert" style={styles.status}>
            {message}
          </Text>
          <Action
            label={t("AddSongRetryChords")}
            icon="refresh"
            onPress={() => void start(retrySong)}
          />
          <Action
            label={t("AddSongStart")}
            icon="microphone"
            onPress={() => void start()}
          />
        </>
      )}
      {showTip && (
        <View style={styles.tip}>
          <View style={styles.tipRow}>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded }}
              accessibilityLabel={t("AddSongControlCenter")}
              style={styles.tipButton}
              onPress={() => setExpanded(!expanded)}
            >
              <Image
                accessible={false}
                source={require("../../../assets/images/splash-pick.webp")}
                style={styles.tipPick}
                resizeMode="contain"
              />
              <Text style={styles.tipText}>{t("AddSongControlCenter")}</Text>
              <MaterialCommunityIcons
                name={expanded ? "chevron-up" : "chevron-down"}
                color={palette.glass.accent}
                size={20}
              />
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("Close")}
              style={styles.tipClose}
              onPress={() => setTipRequest(undefined)}
            >
              <MaterialCommunityIcons
                name="close"
                color={palette.glass.muted}
                size={20}
              />
            </Pressable>
          </View>
          {expanded && (
            <Text style={styles.tipSteps}>
              {t("AddSongControlCenterSteps")}
            </Text>
          )}
        </View>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  tip: {
    width: "100%",
    maxWidth: 420,
    borderRadius: 16,
    backgroundColor: palette.glass.cell
  },
  tipRow: { flexDirection: "row", alignItems: "center" },
  tipButton: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 48,
    paddingVertical: 10,
    paddingLeft: 12
  },
  tipPick: { width: 28, height: 28 },
  tipText: {
    flex: 1,
    color: palette.glass.accent,
    fontSize: 15,
    fontWeight: "600"
  },
  tipClose: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center"
  },
  tipSteps: {
    paddingHorizontal: 14,
    paddingBottom: 14,
    color: palette.glass.ink,
    fontSize: 14,
    lineHeight: 22
  },
  content: {
    flexGrow: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
    gap: 16,
    width: "100%",
    maxWidth: 680,
    alignSelf: "center"
  },
  title: {
    color: palette.glass.ink,
    fontSize: 28,
    fontWeight: "600",
    textAlign: "center"
  },
  hint: {
    color: palette.glass.muted,
    fontSize: 14,
    lineHeight: 22,
    textAlign: "center",
    maxWidth: 420
  },
  orbit: { alignItems: "center", justifyContent: "center", marginVertical: 16 },
  halo: {
    ...StyleSheet.absoluteFillObject,
    borderRadius: 180,
    borderWidth: 1,
    borderColor: palette.glass.accent,
    backgroundColor: palette.glass.cell
  },
  disc: {
    overflow: "hidden",
    padding: 5,
    borderWidth: 1,
    borderColor: palette.gold.rimLight,
    elevation: 12,
    shadowColor: palette.gold.glow,
    shadowOpacity: 0.5,
    shadowRadius: 22,
    shadowOffset: { width: 0, height: 0 }
  },
  innerDisc: {
    flex: 1,
    borderRadius: 150,
    backgroundColor: palette.recorder.body,
    justifyContent: "center",
    alignItems: "center",
    borderWidth: 2,
    borderColor: palette.gold.rimShade
  },
  status: {
    color: palette.glass.ink,
    fontSize: 15,
    lineHeight: 23,
    textAlign: "center"
  },
  result: {
    alignItems: "center",
    gap: 20,
    padding: 24,
    width: "100%",
    backgroundColor: palette.glass.card,
    borderWidth: 1,
    borderColor: palette.glass.edge,
    borderRadius: 22
  },
  cover: {
    width: 160,
    height: 160,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: palette.glass.edge
  },
  words: { width: "100%", alignItems: "center", gap: 8 },
  analysis: { width: "100%" },
  resultFooter: {
    width: "100%",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    paddingTop: 20,
    borderTopWidth: 1,
    borderColor: palette.glass.surfaceEdge
  },
  songTitle: {
    color: palette.glass.ink,
    fontSize: 25,
    lineHeight: 34,
    fontWeight: "600",
    textAlign: "center"
  },
  artist: { color: palette.glass.muted, fontSize: 18, textAlign: "center" },
  metadata: { color: palette.glass.muted, fontSize: 13, textAlign: "center" },
  source: { color: palette.glass.accent, fontSize: 11 },
  pressed: { opacity: 0.75 }
});
