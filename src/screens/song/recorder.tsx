import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Alert,
  AppState,
  FlatList,
  Linking,
  Image,
  Pressable,
  StyleSheet,
  View
} from "react-native";
import Text from "../../components/styled-text";
import { useTranslation } from "react-i18next";
import { saveDocuments } from "@react-native-documents/picker";
import { Action, Sheet } from "./tools";
import { performanceAudio, Take } from "../../components/performance-audio";
import { waitForAppActive } from "../../components/song-autofill/recognition";
import checkMicPermission from "../../components/permissions";
import { fileCanceled } from "../../components/library-files";
import palette from "../../theme/palette";

export default function SongRecorder({
  songId,
  active,
  controlsEnabled = active,
  browseOnly = false,
  onStart,
  open = false,
  onOpened,
  onRecordingChange,
  renderTrigger
}: {
  songId: number;
  active: boolean;
  controlsEnabled?: boolean;
  browseOnly?: boolean;
  onStart: () => void;
  open?: boolean;
  onOpened?: () => void;
  onRecordingChange?: (recording: boolean) => void;
  renderTrigger?: (control: {
    recording: boolean;
    busy: boolean;
    time: string;
    onPress: () => void;
  }) => React.ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const [visible, setVisible] = useState(false);
  const [recording, setRecording] = useState(false);
  const [busy, setBusy] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [takes, setTakes] = useState<Take[]>([]);
  const [playing, setPlaying] = useState("");
  const playingRef = useRef("");
  const playbackRequest = useRef<AbortController | null>(null);
  const recordingRef = useRef(false);
  const recordingStop = useRef<Promise<void> | null>(null);
  const activeRef = useRef(active);
  activeRef.current = active;
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const foreground = useRef(
    AppState.currentState !== "background" &&
      AppState.currentState !== "inactive"
  );
  const listDirty = useRef(false);
  const mounted = useRef(true);
  const operation = useRef(false);
  const opening = useRef<AbortController | null>(null);
  const pendingStart = useRef<{
    controller: AbortController;
    startingTake: boolean;
  } | null>(null);
  const recorderVisit = useRef({ songId });
  const listRequest = useRef(0);
  const listRead = useRef<{ request: number; result: Promise<void> } | null>(
    null
  );
  const stopOwnedPlayback = useCallback(() => {
    const pending = playbackRequest.current;
    pending?.abort();
    playbackRequest.current = null;
    if (pending || playingRef.current) performanceAudio.stopPlayback();
    playingRef.current = "";
    if (mounted.current) setPlaying("");
  }, []);
  const stopOwnedRecording = useCallback(() => {
    if (recordingStop.current) return recordingStop.current;
    if (!recordingRef.current) return Promise.resolve();
    const stop = performanceAudio
      .stop()
      .then(() => {
        recordingRef.current = false;
        if (mounted.current) setRecording(false);
      })
      .finally(() => {
        recordingStop.current = null;
      });
    recordingStop.current = stop;
    return stop;
  }, []);
  const reportListError = useCallback(() => {
    if (
      mounted.current &&
      activeRef.current &&
      visibleRef.current &&
      foreground.current
    )
      Alert.alert(t("RecordingError"));
  }, [t]);
  useEffect(() => {
    recorderVisit.current = { songId };
  }, [active, songId, visible]);
  useEffect(() => {
    listRequest.current++;
    listDirty.current = true;
    setTakes([]);
  }, [songId]);
  const load = useCallback(() => {
    // A stop or deletion can resolve after navigation and call the old loader.
    if (recorderVisit.current.songId !== songId) return Promise.resolve();
    if (listRead.current?.request === listRequest.current) {
      listDirty.current = true;
      return listRead.current.result;
    }
    const request = ++listRequest.current;
    const isCurrent = () => mounted.current && request === listRequest.current;
    const needsRefresh = () =>
      listDirty.current &&
      activeRef.current &&
      visibleRef.current &&
      foreground.current;
    const read = async () => {
      do {
        listDirty.current = false;
        try {
          const files = await performanceAudio.list(songId);
          if (!isCurrent()) return;
          if (!needsRefresh()) setTakes(files);
        } catch (error) {
          if (!isCurrent()) return;
          if (needsRefresh()) continue;
          listDirty.current = true;
          throw error;
        }
      } while (needsRefresh());
    };
    const result = read().finally(() => {
      if (listRead.current?.request === request) listRead.current = null;
    });
    listRead.current = { request, result };
    return result;
  }, [songId]);
  useEffect(() => {
    if (!open || !active) return;
    setVisible(true);
    void load().catch(reportListError);
    onOpened?.();
  }, [open, active, load, onOpened, reportListError]);
  useEffect(() => {
    if (visible && active && foreground.current && listDirty.current)
      void load().catch(reportListError);
  }, [visible, active, load, reportListError]);
  const run = async (action: () => Promise<void>) => {
    if (operation.current || !mounted.current || !activeRef.current) return;
    operation.current = true;
    setBusy(true);
    try {
      await action();
    } catch (error) {
      if (
        !fileCanceled(error) &&
        mounted.current &&
        activeRef.current &&
        foreground.current &&
        !pendingStart.current?.controller.signal.aborted
      )
        Alert.alert(t("RecordingError"), t("RecordingErrorHint"));
    } finally {
      pendingStart.current = null;
      operation.current = false;
      if (mounted.current) setBusy(false);
    }
  };
  useEffect(() => {
    mounted.current = true;
    if (!playingRef.current) setPlaying("");
    const listener = performanceAudio.listen((event) => {
      if (event.state === "stopped" || event.state === "playbackInterrupted") {
        playingRef.current = "";
        setPlaying("");
        if (event.state === "playbackInterrupted") {
          playbackRequest.current?.abort();
          playbackRequest.current = null;
        }
      }
      const file = event.uri?.split(/[\\/]/).pop();
      const owner = /^song-(\d+)-/.exec(file ?? "");
      if (owner && Number(owner[1]) !== songId) return;
      if (["processing", "error", "interrupted"].includes(event.state)) {
        pendingStart.current?.controller.abort();
        recordingRef.current = false;
        setRecording(false);
      }
      if (
        [
          "processing",
          "saved",
          "error",
          "processingFailed",
          "interrupted"
        ].includes(event.state)
      ) {
        listDirty.current = true;
        if (
          activeRef.current &&
          visibleRef.current &&
          foreground.current &&
          listRead.current?.request !== listRequest.current
        )
          void load().catch(reportListError);
        if (activeRef.current) {
          if (event.state === "error")
            Alert.alert(t("RecordingError"), t("RecordingErrorHint"));
          if (event.state === "interrupted")
            Alert.alert(t("RecordingInterrupted"));
          if (event.state === "processingFailed")
            Alert.alert(t("RecordingPolishFailed"));
        }
      }
    });
    const background = AppState.addEventListener("change", (state) => {
      foreground.current = state === "active";
      if (state !== "active") {
        opening.current?.abort();
        // The permission dialog can temporarily take focus before capture.
        if (pendingStart.current?.startingTake)
          pendingStart.current.controller.abort();
        stopOwnedPlayback();
        void stopOwnedRecording().catch(() => undefined);
      } else if (activeRef.current && visibleRef.current && listDirty.current) {
        void load().catch(reportListError);
      }
    });
    return () => {
      mounted.current = false;
      opening.current?.abort();
      pendingStart.current?.controller.abort();
      listener.remove();
      background.remove();
      stopOwnedPlayback();
      void stopOwnedRecording().catch(() => undefined);
    };
  }, [load, reportListError, songId, stopOwnedPlayback, stopOwnedRecording, t]);
  useEffect(() => {
    if (!active) {
      opening.current?.abort();
      pendingStart.current?.controller.abort();
      setVisible(false);
      stopOwnedPlayback();
      void stopOwnedRecording().catch(() => undefined);
    }
  }, [active, stopOwnedPlayback, stopOwnedRecording]);
  useEffect(() => {
    if (!recording || !active) return;
    const started = Date.now();
    let timer: ReturnType<typeof setTimeout>;
    const update = () => {
      const elapsed = Math.max(0, Date.now() - started);
      setSeconds(Math.floor(elapsed / 1000));
      timer = setTimeout(update, 1000 - (elapsed % 1000));
    };
    update();
    return () => clearTimeout(timer);
  }, [recording, active]);
  const time = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  useEffect(() => {
    onRecordingChange?.(recording);
  }, [recording, onRecordingChange]);
  const openRecorder = () =>
    void run(async () => {
      const request = new AbortController();
      opening.current = request;
      await stopOwnedRecording();
      if (request.signal.aborted) return;
      await load();
      if (mounted.current && activeRef.current && !request.signal.aborted)
        setVisible(true);
    });
  const recordControl = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t("StartRecording")}
      disabled={busy}
      style={styles.recordControl}
      onPress={() =>
        void run(async () => {
          const controller = new AbortController();
          pendingStart.current = { controller, startingTake: false };
          if (recordingStop.current) await recordingStop.current;
          if (controller.signal.aborted) return;
          const granted = await checkMicPermission(true);
          if (controller.signal.aborted) return;
          if (!granted) {
            Alert.alert(t("ErrorMicAccess"), t("ConfigurePermissions"), [
              { text: t("Cancel"), style: "cancel" },
              {
                text: t("ConfigurePermissions"),
                onPress: () => void Linking.openSettings()
              }
            ]);
            return;
          }
          await waitForAppActive(controller.signal);
          if (
            controller.signal.aborted ||
            !mounted.current ||
            !activeRef.current ||
            AppState.currentState !== "active"
          )
            return;
          performanceAudio.stopPlayback();
          pendingStart.current.startingTake = true;
          await performanceAudio.start(songId);
          recordingRef.current = true;
          if (
            controller.signal.aborted ||
            !mounted.current ||
            !activeRef.current ||
            AppState.currentState !== "active"
          ) {
            await stopOwnedRecording();
            return;
          }
          setRecording(true);
          setVisible(false);
          onStart();
        })
      }
    >
      <Image
        source={require("../../../assets/images/gold-record-button.webp")}
        style={styles.recordImage}
      />
      <Text style={styles.recordCaption}>
        {t(busy ? "FileLoading" : "StartRecording")}
      </Text>
    </Pressable>
  );
  return (
    <View>
      {!browseOnly &&
        (renderTrigger ? (
          renderTrigger({
            recording,
            busy: busy || !controlsEnabled,
            time,
            onPress: openRecorder
          })
        ) : (
          <Action
            glass
            compact
            label={recording ? `■ ${time}` : t("RecordPerformance")}
            icon={recording ? "stop" : "record-circle"}
            accessibilityLabel={t(
              recording ? "StopRecording" : "RecordPerformance"
            )}
            selected={recording}
            disabled={busy || !controlsEnabled}
            onPress={openRecorder}
          />
        ))}
      {recording && !renderTrigger && (
        <Text style={styles.elapsed}>{time}</Text>
      )}
      {visible && active && (
        <Sheet
          compact
          scrollable={false}
          footer={browseOnly ? undefined : recordControl}
          title={t(takes.length ? "MyRecordings" : "RecordPerformance")}
          onClose={() => {
            if (!busy) {
              stopOwnedPlayback();
              setVisible(false);
            }
          }}
        >
          {takes.length ? (
            <FlatList
              data={takes}
              keyExtractor={(take) => take.path}
              initialNumToRender={6}
              maxToRenderPerBatch={6}
              windowSize={5}
              style={styles.takeList}
              contentContainerStyle={styles.takes}
              renderItem={({ item: take }) => (
                <View key={take.path} style={styles.card}>
                  <Text style={styles.title}>
                    {new Date(take.date).toLocaleString(
                      i18n.language === "ua" ? "uk" : i18n.language
                    )}
                  </Text>
                  {take.interrupted && (
                    <Text style={styles.hint}>{t("RecordingInterrupted")}</Text>
                  )}
                  {take.processing && (
                    <Text style={styles.hint}>{t("RecordingProcessing")}</Text>
                  )}
                  <View style={styles.row}>
                    <Action
                      glass
                      label={playing === take.path ? "■" : "▶"}
                      icon={playing === take.path ? "stop" : "play"}
                      accessibilityLabel={t(
                        playing === take.path ? "StopPlayback" : "ListenTake"
                      )}
                      selected={playing === take.path}
                      disabled={busy || take.processing}
                      onPress={() =>
                        void run(async () => {
                          if (playingRef.current === take.path) {
                            stopOwnedPlayback();
                            return;
                          }
                          const request = new AbortController();
                          playbackRequest.current = request;
                          try {
                            await performanceAudio.play(take.path);
                            if (
                              request.signal.aborted ||
                              !mounted.current ||
                              !activeRef.current ||
                              AppState.currentState !== "active"
                            ) {
                              // Native playTake starts on its serial queue before
                              // resolving. A cancelled request has already issued
                              // its stop; a late response must not stop new audio.
                              if (playbackRequest.current === request)
                                stopOwnedPlayback();
                              return;
                            }
                            playingRef.current = take.path;
                            setPlaying(take.path);
                          } catch (error) {
                            if (!request.signal.aborted) throw error;
                          } finally {
                            if (playbackRequest.current === request)
                              playbackRequest.current = null;
                          }
                        })
                      }
                    />
                    <Action
                      glass
                      label="↗"
                      icon="export-variant"
                      accessibilityLabel={t("SaveRecordingFile")}
                      disabled={busy || take.processing}
                      onPress={() =>
                        void run(async () => {
                          stopOwnedPlayback();
                          const result = await saveDocuments({
                            sourceUris: [encodeURI(`file://${take.path}`)],
                            mimeType: take.path.endsWith(".wav")
                              ? "audio/wav"
                              : "audio/mp4",
                            fileName: take.path.split(/[\\/]/).pop(),
                            copy: true
                          });
                          if (result.some((file) => file.error))
                            throw new Error("Save failed");
                        })
                      }
                    />
                    <Action
                      glass
                      label="×"
                      icon="trash-can-outline"
                      accessibilityLabel={t("DeleteTake")}
                      disabled={busy || take.processing}
                      onPress={() => {
                        const visit = recorderVisit.current;
                        Alert.alert(t("DeleteTake"), t("DeleteTakeHint"), [
                          { text: t("Cancel"), style: "cancel" },
                          {
                            text: t("DeleteTake"),
                            style: "destructive",
                            onPress: () =>
                              void run(async () => {
                                if (visit !== recorderVisit.current) return;
                                if (!(await performanceAudio.remove(take.path)))
                                  throw new Error("RecordingDeleteFailed");
                                if (mounted.current) await load();
                              })
                          }
                        ]);
                      }}
                    />
                  </View>
                </View>
              )}
            />
          ) : browseOnly ? (
            <Text style={[styles.hint, styles.empty]}>{t("NoRecordings")}</Text>
          ) : null}
        </Sheet>
      )}
    </View>
  );
}
const styles = StyleSheet.create({
  takeList: { flexGrow: 0, flexShrink: 1 },
  takes: { gap: 8, padding: 12 },
  empty: { padding: 16 },
  elapsed: {
    color: palette.glass.ink,
    fontSize: 12,
    textAlign: "center",
    marginTop: 4,
    fontVariant: ["tabular-nums"]
  },
  recordImage: { width: 48, height: 48 },
  recordControl: {
    flexDirection: "row",
    alignItems: "center",
    padding: 12,
    gap: 10
  },
  recordCaption: { flexShrink: 1, color: palette.glass.ink, fontSize: 16 },
  hint: { fontSize: 14, lineHeight: 21, color: palette.glass.muted },
  card: {
    padding: 12,
    gap: 10,
    borderRadius: 18,
    backgroundColor: palette.glass.card,
    borderWidth: 1,
    borderColor: palette.glass.edge
  },
  title: { fontSize: 16, color: palette.glass.ink, fontWeight: "600" },
  row: { flexDirection: "row", flexWrap: "wrap", gap: 8 }
});
