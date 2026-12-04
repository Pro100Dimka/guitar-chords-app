// src/tuner/Tuner.tsx
import React, {
  FC,
  Dispatch,
  SetStateAction,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState
} from "react";
import MicrophoneStream, { AudioBufferEvent } from "./MicrophoneStream";
import {
  AlphaType,
  Canvas,
  CanvasRef,
  ColorType
} from "@shopify/react-native-skia";
import { useSharedValue, withTiming } from "react-native-reanimated";
import Strings from "./strings";
import GuitarSurface from "../../components/guitar-surface";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { guitarLayout } from "./guitar-layout";
import NoteIndicator from "./note-indicator";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { runOnJS } from "react-native-worklets";
import { INote, ITunerConfig } from "@/@interfaces";
import {
  Dimensions,
  Platform,
  View,
  StyleSheet,
  Pressable,
  ScrollView,
  TextInput,
  useWindowDimensions
} from "react-native";
import LinearGradient from "react-native-linear-gradient";
import MaterialCommunityIcons from "react-native-vector-icons/MaterialCommunityIcons";
import { calibratedNote, signalLevels } from "./chromatic-signal";
import Text from "../../components/styled-text";
import defConfig from "./config";
import TunerButtons from "./buttons";
import { usePreferences } from "@/components/preferences";
import { performanceAudio } from "../../components/performance-audio";
import TuningSheet from "./tuning-sheet";
import { guitarTunings, noteNames, standardTuning } from "./tunings";
import { playGuitar, warmGuitar } from "../../components/guitar-audio";
import ChromaticWheel, { chromaticLayout } from "./chormatic-wheel";
import { Action, Sheet } from "../song/tools";
import { useTranslation } from "react-i18next";
import palette from "../../theme/palette";
import { TunerReadyContext } from "../../components/startup";

const Tuner: FC<{ active: boolean }> = ({ active }) => {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const { fontScale } = useWindowDimensions();
  const [controlsHeight, setControlsHeight] = useState(126);
  const reportReady = useContext(TunerReadyContext);
  const canvas = useRef<CanvasRef>(null);
  const [loadedBackground, setLoadedBackground] = useState("");
  const [layoutReady, setLayoutReady] = useState(false);
  const [stringsReady, setStringsReady] = useState(false);
  const [dialReady, setDialReady] = useState(false);
  const [chromaticReady, setChromaticReady] = useState(false);
  const [controlsReady, setControlsReady] = useState(false);
  const [painted, setPainted] = useState(false);
  const [renderError, setRenderError] = useState(false);
  const [renderAttempt, setRenderAttempt] = useState(0);
  const [captureAttempt, setCaptureAttempt] = useState(0);
  const [captureFailed, setCaptureFailed] = useState(false);
  const markStringsReady = useCallback(() => setStringsReady(true), []);
  const markDialReady = useCallback(() => setDialReady(true), []);
  const markChromaticReady = useCallback(() => setChromaticReady(true), []);
  const markControlsReady = useCallback(() => setControlsReady(true), []);
  const chromaticOctave = usePreferences((state) => state.chromaticOctave);
  const tunerReference = usePreferences((state) => state.tunerReference);
  const tunerSpectrum = usePreferences((state) => state.tunerSpectrum);
  const referenceRef = useRef(tunerReference);
  referenceRef.current = tunerReference;
  const spectrumRef = useRef(tunerSpectrum);
  spectrumRef.current = tunerSpectrum;
  const signal = useSharedValue<number[]>([]);
  const [chooseCalibration, setChooseCalibration] = useState(false);
  const [referenceInput, setReferenceInput] = useState(String(tunerReference));
  const [referenceNote, setReferenceNote] = useState("A");
  const [referencePlaying, setReferencePlaying] = useState(false);
  const pendingPreview = useRef<AbortController | null>(null);
  const referenceTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined
  );
  const [chooseOctave, setChooseOctave] = useState(false);
  const customTuning = usePreferences((state) => state.customTuning);
  const tuning = usePreferences((state) => state.tuning);
  const [chooseTuning, setChooseTuning] = useState(false);
  const fill = useSharedValue(0);
  const fillKey = useSharedValue("");
  const tuningState = useRef({
    key: "",
    since: 0,
    lastFrame: 0,
    confirmed: "",
    outsideSince: 0,
    ignoreUntil: 0
  });
  const cueTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const selectedString = usePreferences((state) => state.stringIndex);
  const instrument = usePreferences((state) => state.instrument);
  const autoDetect = usePreferences((state) => state.autoDetect);
  const { width, height } = Dimensions.get("window");
  const [layout, setLayout] = useState({ width, height });
  const rms = useSharedValue(0);
  const plucks = useSharedValue<number[]>([]);
  const note = useSharedValue<INote | null>(null);
  const [accessibleReading, setReading] = useState<INote | null>(null);
  const readingRef = useRef<INote | null>(null);
  const setAccessibleReading = useCallback((next: INote | null) => {
    const previous = readingRef.current;
    if (
      previous === next ||
      (previous &&
        next &&
        previous.name === next.name &&
        previous.octave === next.octave &&
        previous.direction === next.direction &&
        previous.pitch.toFixed(1) === next.pitch.toFixed(1))
    )
      return;
    readingRef.current = next;
    setReading(next);
  }, []);
  const readingUpdatedAt = useRef(0);
  const config = {
    ...defConfig,
    selectedInstrument: instrument,
    autoDetect
  };
  const setConfig: Dispatch<SetStateAction<ITunerConfig>> = (update) => {
    const next = typeof update === "function" ? update(config) : update;
    usePreferences.getState().update({
      instrument: next.selectedInstrument,
      autoDetect: next.autoDetect
    });
  };
  const isChromatic = config.selectedInstrument === "chromatic";
  const backgroundKey = "guitar";
  const backgroundReady = loadedBackground === backgroundKey;
  const contentTop = insets.top + controlsHeight + 16;
  const labelInset = insets.top + controlsHeight + 8;
  const labelLines = fontScale > 1.3 ? 2 : 1;
  const navigationHeight =
    64 + 16 * (labelLines * Math.min(fontScale, 1.3) - 1) + insets.bottom;
  const chromaticHeight = Math.max(
    420,
    layout.height - contentTop - navigationHeight - 8
  );
  const graphicsReady =
    controlsReady && (isChromatic ? chromaticReady : stringsReady && dialReady);
  useEffect(() => {
    // Missing font/image callbacks must not leave a permanently invisible tuner.
    if (!active || renderError || (painted && backgroundReady)) return;
    // Cold native shader compilation can outlast several seconds, especially
    // on a simulator or an older device. Keep the actual frame check intact.
    const timeout = setTimeout(() => setRenderError(true), 30000);
    return () => clearTimeout(timeout);
  }, [active, backgroundReady, painted, renderAttempt, renderError]);
  useEffect(() => {
    if (
      !active ||
      painted ||
      !backgroundReady ||
      !layoutReady ||
      !graphicsReady
    )
      return;
    let mounted = true;
    let frame = 0;
    let retry: ReturnType<typeof setTimeout> | undefined;
    // The visible watchdog must not discard a valid native frame that
    // completes late. Bound further retries separately from the UI timeout.
    const retryDeadline = Date.now() + 120000;
    const capture = async () => {
      try {
        if (!canvas.current) throw new Error("Tuner canvas unavailable");
        const image = await canvas.current.makeImageSnapshotAsync();
        let visible = false;
        try {
          const hole = (
            isChromatic
              ? chromaticLayout(layout.width, chromaticHeight)
              : guitarLayout(layout.width, layout.height)
          ).hole;
          const x = Math.floor(
            ((hole.x + hole.width / 2) * image.width()) / layout.width
          );
          const y = Math.floor(
            ((hole.y + hole.height / 2) * image.height()) /
              (isChromatic ? chromaticHeight : layout.height)
          );
          const pixels = image.readPixels(x, y, {
            width: 1,
            height: 1,
            colorType: ColorType.RGBA_8888,
            alphaType: AlphaType.Unpremul
          });
          visible = !!pixels && pixels[3] > 0;
        } finally {
          image.dispose();
        }
        if (!visible) throw new Error("Tuner frame is empty");
        if (mounted) {
          setPainted(true);
          setRenderError(false);
        }
      } catch {
        if (!mounted || Date.now() >= retryDeadline) return;
        retry = setTimeout(() => void capture(), 250);
      }
    };
    frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => void capture());
    });
    return () => {
      mounted = false;
      cancelAnimationFrame(frame);
      if (retry !== undefined) clearTimeout(retry);
    };
  }, [
    active,
    painted,
    backgroundReady,
    layoutReady,
    graphicsReady,
    isChromatic,
    layout.width,
    layout.height,
    chromaticHeight,
    renderAttempt
  ]);
  useEffect(() => {
    if (!painted) return;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => reportReady?.());
    });
    return () => cancelAnimationFrame(frame);
  }, [painted, reportReady]);
  const stageWidth = layout.width;
  const guitar = guitarLayout(stageWidth, layout.height);
  useEffect(() => {
    if (!active) return;
    MicrophoneStream.setKeepAwake(true, "tuner");
    return () => {
      MicrophoneStream.setKeepAwake(false, "tuner");
      pendingPreview.current?.abort();
      performanceAudio.stopPlayback();
    };
  }, [active]);
  const strings = useMemo(() => {
    const source = config.instruments[config.selectedInstrument].stringNotes;
    if (config.selectedInstrument !== "guitar" || !source) return source;
    const selected =
      tuning === "custom"
        ? customTuning
        : (guitarTunings[tuning]?.notes ?? standardTuning);
    return source.map((string, index) => ({
      ...string,
      name: noteNames[selected[index] % 12],
      octave: Math.floor(selected[index] / 12) - 1
    }));
  }, [config.selectedInstrument, config.instruments, tuning, customTuning]);
  const stringNotes = useMemo(
    () =>
      config.autoDetect || !strings?.length
        ? strings
        : [strings[selectedString] ?? strings[0]],
    [strings, config.autoDetect, selectedString]
  );
  useEffect(() => {
    if (!active || !painted) return;
    const controller = new AbortController();
    const notes = isChromatic
      ? [((chromaticOctave ?? 4) + 1) * 12 + noteNames.indexOf(referenceNote)]
      : (strings ?? []).map(
          (string) => (string.octave + 1) * 12 + noteNames.indexOf(string.name)
        );
    const timer = setTimeout(async () => {
      try {
        for (const midi of notes) {
          if (controller.signal.aborted) break;
          await warmGuitar(
            [midi],
            isChromatic ? tunerReference : 440,
            controller.signal
          );
        }
      } catch (error) {
        if (!controller.signal.aborted)
          console.warn("Tuner reference preparation failed", error);
      }
    }, 80);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [
    strings,
    active,
    painted,
    isChromatic,
    referenceNote,
    chromaticOctave,
    tunerReference
  ]);
  useEffect(() => {
    tuningState.current = {
      key: "",
      since: 0,
      lastFrame: 0,
      confirmed: "",
      outsideSince: 0,
      ignoreUntil: 0
    };
    fill.value = 0;
    fillKey.value = "";
    if (cueTimer.current !== undefined) clearTimeout(cueTimer.current);
  }, [strings, config.autoDetect, selectedString, fill, fillKey]);
  useEffect(() => {
    if (!active) return;
    MicrophoneStream.setTargetNotes(stringNotes ?? []);
  }, [active, stringNotes]);
  useEffect(() => {
    setCaptureFailed(false);
    if (!active) {
      setAccessibleReading(null);
      note.value = null;
      rms.value = 0;
      plucks.value = [];
      return;
    }
    if (isChromatic) {
      note.value = null;
      plucks.value = [];
    }
    setAccessibleReading(null);
    readingUpdatedAt.current = 0;
    let lastBufferAt = Date.now();
    let captureState: "running" | "recovering" | "failed" | "stopped" =
      "running";
    let attempts = 0;
    let nextAttemptAt = 0;
    const id = MicrophoneStream.addListener((input: AudioBufferEvent) => {
      if (captureState === "stopped") return;
      if (captureState === "failed") {
        captureState = "running";
        attempts = 0;
        nextAttemptAt = 0;
        setCaptureFailed(false);
      }
      const calibrated = isChromatic
        ? calibratedNote(input.pitch, referenceRef.current)
        : null;
      const buffer = isChromatic
        ? {
            ...input,
            note: calibrated?.name ?? "Silence",
            octave: calibrated?.octave ?? 0,
            refFreq: calibrated?.refFreq ?? 0,
            direction: calibrated?.direction ?? ("=" as const)
          }
        : input;
      if (isChromatic)
        signal.value = signalLevels(
          input.samples ?? [],
          input.sampleRate ?? 44100,
          spectrumRef.current
        );
      lastBufferAt = Date.now();
      if (captureState === "running" && lastBufferAt - nextAttemptAt > 10000)
        attempts = 0;
      rms.value = buffer.rms;
      if (
        isChromatic &&
        chromaticOctave !== null &&
        buffer.octave !== chromaticOctave
      ) {
        note.value = null;
        setAccessibleReading(null);
        return;
      }
      const cents =
        buffer.pitch > 0 && buffer.refFreq > 0
          ? 1200 * Math.log2(buffer.pitch / buffer.refFreq)
          : NaN;
      const key = `${buffer.note}${buffer.octave}`;
      const now = Date.now();
      const state = tuningState.current;
      if (now < Math.max(state.ignoreUntil, previewUntil.current)) return;
      const valid = Number.isFinite(cents) && buffer.rms > 0.003;
      if (now - readingUpdatedAt.current >= 1000) {
        readingUpdatedAt.current = now;
        setAccessibleReading(
          valid
            ? {
                name: buffer.note,
                octave: buffer.octave,
                pitch: buffer.pitch,
                refFreq: buffer.refFreq,
                direction: buffer.direction
              }
            : null
        );
      }
      if (valid && state.key !== key) {
        state.key = key;
        state.since = 0;
        state.confirmed = "";
        state.outsideSince = 0;
        fillKey.value = key;
        fill.value = 0;
      }
      if (valid && Math.abs(cents) <= 5) {
        if (!state.since || now - state.lastFrame > 220) state.since = now;
        state.outsideSince = 0;
        const progress =
          state.confirmed === key ? 1 : Math.min(1, (now - state.since) / 1100);
        fill.value = withTiming(progress, { duration: 90 });
        if (progress === 1 && state.confirmed !== key) {
          state.confirmed = key;
          if (
            usePreferences.getState().instrument === "guitar" &&
            usePreferences.getState().tunerSound
          ) {
            state.ignoreUntil = now + 950;
            cueTimer.current = setTimeout(
              () => performanceAudio.success(),
              110
            );
          }
        }
      } else {
        state.since = 0;
        if (valid && Math.abs(cents) > 12) {
          if (!state.outsideSince) state.outsideSince = now;
          if (now - state.outsideSince >= 450) state.confirmed = "";
        }
        if (!state.confirmed) fill.value = withTiming(0, { duration: 180 });
      }
      state.lastFrame = now;
      note.value = {
        name: buffer.note,
        refFreq: buffer.refFreq,
        direction: buffer.direction,
        octave: buffer.octave,
        pitch: buffer.pitch
      };
    });
    try {
      MicrophoneStream.startRecording();
    } catch (error) {
      console.warn("Microphone start failed", error);
    }
    const recoveryTimer = setInterval(() => {
      const now = Date.now();
      if (
        captureState !== "running" ||
        now - lastBufferAt < 3000 ||
        now < nextAttemptAt
      )
        return;
      if (attempts >= 3) {
        captureState = "failed";
        setCaptureFailed(true);
        setAccessibleReading(null);
        console.warn("Microphone recovery exhausted");
        return;
      }
      captureState = "recovering";
      attempts++;
      note.value = null;
      rms.value = 0;
      void Promise.resolve()
        .then(() =>
          captureState === "stopped"
            ? false
            : MicrophoneStream.restartRecording()
        )
        .then(
          (started) => {
            if (captureState === "stopped") return;
            captureState = "running";
            lastBufferAt = Date.now();
            nextAttemptAt = lastBufferAt + 1500 * 2 ** (attempts - 1);
            if (!started)
              console.warn("Microphone recovery did not start capture");
          },
          (error) => {
            if (captureState === "stopped") return;
            captureState = "running";
            nextAttemptAt = Date.now() + 1500 * 2 ** (attempts - 1);
            console.warn("Microphone recovery failed", error);
          }
        );
    }, 1500);
    return () => {
      captureState = "stopped";
      clearInterval(recoveryTimer);
      if (cueTimer.current !== undefined) clearTimeout(cueTimer.current);
      performanceAudio.stopPlayback();
      MicrophoneStream.removeListener(id);
      MicrophoneStream.stopRecording();
    };
  }, [
    active,
    note,
    rms,
    plucks,
    fill,
    fillKey,
    signal,
    isChromatic,
    chromaticOctave,
    captureAttempt,
    setAccessibleReading
  ]);
  const previewUntil = useRef(0);
  const selectString = (index: number) => {
    const string = strings?.[index];
    if (!string) return;
    const next = [...plucks.value];
    next[index] = (next[index] ?? 0) + 1;
    plucks.value = next;
    note.value = null;
    setAccessibleReading(null);
    rms.value = 0;
    previewUntil.current = Date.now() + 3100;
    if (cueTimer.current !== undefined) clearTimeout(cueTimer.current);
    pendingPreview.current?.abort();
    const preview = new AbortController();
    pendingPreview.current = preview;
    playGuitar(
      [(string.octave + 1) * 12 + noteNames.indexOf(string.name)],
      440,
      preview.signal
    );
    usePreferences.getState().update({ stringIndex: index, autoDetect: false });
  };
  const tapGesture = Gesture.Tap().onBegin((e) => {
    if (!strings?.length || isChromatic) return;
    const { x, y } = e;
    const spacing = guitar.stringWidth / Math.max(1, strings.length - 1);
    const index = Math.round((x - guitar.stringLeft) / spacing);
    if (
      index >= 0 &&
      index < strings.length &&
      Math.abs(x - guitar.stringLeft - index * spacing) <= spacing / 2 &&
      y >= 0 &&
      y <= Math.min(layout.height, guitar.stringBottom + 10)
    )
      runOnJS(selectString)(index);
  });

  const currString = stringNotes?.length === 1 ? stringNotes[0] : null;
  const octaveLayout = chromaticLayout(stageWidth, chromaticHeight);
  const readingFrame = isChromatic ? octaveLayout.hole : guitar.hole;
  const selectOctave = (value: number | null) => {
    stopReference();
    note.value = null;
    usePreferences.getState().update({ chromaticOctave: value });
    setChooseOctave(false);
  };
  useEffect(() => {
    if (!active || !isChromatic) setReferencePlaying(false);
    if (!active) return;
    return () => {
      pendingPreview.current?.abort();
      pendingPreview.current = null;
      if (referenceTimer.current !== undefined)
        clearTimeout(referenceTimer.current);
      referenceTimer.current = undefined;
      performanceAudio.stopPlayback();
    };
  }, [active, isChromatic]);
  const stopReference = useCallback(() => {
    const preview = pendingPreview.current;
    pendingPreview.current = null;
    preview?.abort();
    previewUntil.current = Math.min(previewUntil.current, Date.now() + 180);
    if (referenceTimer.current !== undefined)
      clearTimeout(referenceTimer.current);
    referenceTimer.current = undefined;
    if (preview) performanceAudio.stopPlayback();
    setReferencePlaying(false);
  }, []);
  useEffect(() => {
    stopReference();
  }, [chromaticOctave, stopReference]);
  const playReference = () => {
    if (referencePlaying) {
      stopReference();
      return;
    }
    const name = referenceNote;
    const octave = chromaticOctave ?? 4;
    previewUntil.current = Date.now() + 3300;
    note.value = null;
    pendingPreview.current?.abort();
    const preview = new AbortController();
    pendingPreview.current = preview;
    playGuitar(
      [(octave + 1) * 12 + noteNames.indexOf(name)],
      tunerReference,
      preview.signal
    );
    setReferencePlaying(true);
    referenceTimer.current = setTimeout(stopReference, 3100);
  };
  const applyReference = (value: number) => {
    if (!Number.isInteger(value) || value < 400 || value > 480) return;
    stopReference();
    note.value = null;
    fill.value = 0;
    tuningState.current.confirmed = "";
    usePreferences.getState().update({ tunerReference: value });
    setChooseCalibration(false);
  };

  return (
    <View
      style={styles.container}
      onLayout={({ nativeEvent }) => {
        const next = nativeEvent.layout;
        setLayout((previous) =>
          previous.width === next.width && previous.height === next.height
            ? previous
            : next
        );
        setLayoutReady(
          nativeEvent.layout.width > 0 && nativeEvent.layout.height > 0
        );
      }}
    >
      <GuitarSurface
        artwork={guitar.artwork}
        chromatic={isChromatic}
        topInset={insets.top}
        imageKey={`${backgroundKey}:${renderAttempt}`}
        onBackgroundLoad={() => setLoadedBackground(backgroundKey)}
        onBackgroundError={() => setRenderError(true)}
        pointerEvents={painted && backgroundReady ? "auto" : "none"}
        accessibilityElementsHidden={!painted || !backgroundReady}
        importantForAccessibility={
          !painted || !backgroundReady ? "no-hide-descendants" : "auto"
        }
        style={[
          styles.flex,
          { width: stageWidth },
          (!painted || !backgroundReady) && styles.hidden
        ]}
      >
        <ScrollView
          scrollEnabled={isChromatic}
          bounces={false}
          contentContainerStyle={{
            height: isChromatic ? chromaticHeight : layout.height
          }}
          style={[
            StyleSheet.absoluteFillObject,
            isChromatic && { top: contentTop, bottom: navigationHeight + 8 }
          ]}
        >
          <GestureDetector gesture={tapGesture}>
            <Canvas
              key={renderAttempt}
              ref={canvas}
              style={styles.flex}
              accessible={false}
            >
              {config.selectedInstrument === "guitar" ? (
                <>
                  <NoteIndicator
                    onReady={markDialReady}
                    note={note}
                    fill={fill}
                    rms={rms}
                    currString={currString}
                    width={stageWidth}
                    height={layout.height}
                  />
                  <Strings
                    labelTopInset={labelInset}
                    onReady={markStringsReady}
                    width={stageWidth}
                    height={layout.height}
                    rms={rms}
                    plucks={plucks}
                    fill={fill}
                    fillKey={fillKey}
                    note={note}
                    stringNotes={strings}
                    currString={currString}
                  />
                </>
              ) : (
                <ChromaticWheel
                  onReady={markChromaticReady}
                  note={note}
                  fill={fill}
                  rms={rms}
                  signal={signal}
                  width={stageWidth}
                  height={chromaticHeight}
                />
              )}
            </Canvas>
          </GestureDetector>
          <View
            accessible={Platform.OS !== "android"}
            screenReaderFocusable
            importantForAccessibility="yes"
            accessibilityRole="text"
            accessibilityLabel={t("TunerMeasurement")}
            accessibilityLiveRegion={active ? "polite" : "none"}
            accessibilityValue={{
              text: accessibleReading
                ? t("TunerReading", {
                    note: `${accessibleReading.name}${accessibleReading.octave}`,
                    frequency: accessibleReading.pitch.toFixed(1),
                    status: t(
                      (
                        {
                          "=": "TunerInTune",
                          "<": "TunerLow",
                          ">": "TunerHigh"
                        } as Record<string, string>
                      )[accessibleReading.direction] ?? "TunerListening"
                    )
                  })
                : t("TunerListening")
            }}
            pointerEvents="none"
            style={[
              styles.accessibleReading,
              {
                left: readingFrame.x,
                top: readingFrame.y,
                width: readingFrame.width,
                height: readingFrame.height
              }
            ]}
          />
          {!isChromatic && strings && (
            <View
              pointerEvents="box-none"
              style={StyleSheet.absoluteFillObject}
            >
              {strings.map((string, index) => {
                const spacing =
                  guitar.stringWidth / Math.max(1, strings.length - 1);
                return (
                  <Pressable
                    key={index}
                    accessibilityRole="radio"
                    accessibilityLabel={t("TunerStringLabel", {
                      number: strings.length - index,
                      note: `${string.name}${string.octave}`
                    })}
                    accessibilityState={{
                      selected: !autoDetect && selectedString === index
                    }}
                    onPress={() => selectString(index)}
                    style={[
                      styles.accessibleString,
                      {
                        left: guitar.stringLeft + spacing * index - spacing / 2,
                        top: 15 + labelInset,
                        width: spacing
                      }
                    ]}
                  />
                );
              })}
            </View>
          )}
          {isChromatic && (
            <View
              pointerEvents="box-none"
              style={StyleSheet.absoluteFillObject}
            >
              <View
                style={[
                  styles.referenceOptions,
                  {
                    top: octaveLayout.panelTop,
                    left: octaveLayout.panelLeft,
                    width: octaveLayout.panelWidth,
                    height: octaveLayout.panelHeight
                  }
                ]}
              >
                <LinearGradient
                  pointerEvents="none"
                  colors={palette.chromatic.controlFace}
                  style={StyleSheet.absoluteFillObject}
                />
                <View style={styles.referenceContent}>
                  {noteNames.map((name) => (
                    <Pressable
                      key={name}
                      accessibilityRole="button"
                      accessibilityLabel={t("ReferenceNote", { note: name })}
                      accessibilityState={{ selected: referenceNote === name }}
                      onPress={() => {
                        stopReference();
                        setReferenceNote(name);
                      }}
                      style={[
                        styles.referenceNote,
                        {
                          height: octaveLayout.rowHeight
                        },
                        accessibleReading?.name === name &&
                          styles.detectedReference,
                        referenceNote === name && styles.selectedReference
                      ]}
                    >
                      <Text
                        maxFontSizeMultiplier={1.3}
                        numberOfLines={1}
                        adjustsFontSizeToFit
                        minimumFontScale={0.65}
                        style={[
                          styles.referenceLabel,
                          {
                            fontSize: Math.min(
                              13,
                              Math.max(8, octaveLayout.cellWidth * 0.5)
                            )
                          },
                          accessibleReading?.name === name &&
                            styles.detectedReferenceLabel
                        ]}
                      >
                        {name}
                      </Text>
                    </Pressable>
                  ))}
                </View>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("ChooseOctave")}
                onPress={() => setChooseOctave(true)}
                style={[
                  styles.octaveButton,
                  {
                    top: octaveLayout.octaveTop,
                    width: octaveLayout.octaveWidth,
                    left: octaveLayout.octaveLeft
                  }
                ]}
              >
                <LinearGradient
                  colors={[
                    palette.gold.rimLight,
                    palette.gold.rimShade,
                    palette.glass.control,
                    palette.gold.center
                  ]}
                  locations={[0, 0.12, 0.5, 1]}
                  style={StyleSheet.absoluteFillObject}
                />
                <View pointerEvents="none" style={styles.octaveInset} />
                <Text style={styles.octaveLabel}>
                  {t("OctaveButton", { value: chromaticOctave ?? t("Auto") })}
                </Text>
                <MaterialCommunityIcons
                  name="chevron-down"
                  size={18}
                  color={palette.gold.top}
                />
              </Pressable>
            </View>
          )}
        </ScrollView>
      </GuitarSurface>
      <View
        pointerEvents={painted && backgroundReady ? "box-none" : "none"}
        style={[
          styles.controls,
          (!painted || !backgroundReady) && styles.hidden,
          { top: insets.top }
        ]}
      >
        <TunerButtons
          key={renderAttempt}
          config={config}
          setConfig={setConfig}
          tuning={tuning}
          onReady={markControlsReady}
          onOpenTuning={() => setChooseTuning(true)}
          compact={layout.height < 420}
          reference={tunerReference}
          onLayout={({ nativeEvent }) =>
            setControlsHeight(nativeEvent.layout.height)
          }
          spectrum={tunerSpectrum}
          referencePlaying={referencePlaying}
          onVisualization={() =>
            usePreferences.getState().update({ tunerSpectrum: !tunerSpectrum })
          }
          onCalibration={() => {
            setReferenceInput(String(tunerReference));
            setChooseCalibration(true);
          }}
          onReference={playReference}
        />
      </View>
      {chooseOctave && (
        <Sheet
          musical
          title={t("ChooseOctave")}
          onClose={() => setChooseOctave(false)}
        >
          <Text style={styles.octaveHint}>{t("OctaveHint")}</Text>
          <Action
            label={t("OctaveAutoReset")}
            selected={chromaticOctave === null}
            onPress={() => selectOctave(null)}
          />
          <View style={styles.octaveChoices}>
            {[1, 2, 3, 4, 5, 6].map((value) => (
              <View key={value} style={styles.octaveChoice}>
                <Action
                  label={`${t("OctaveButton", { value })}\n${value === 1 ? "E" : "C"}${value} - B${value}`}
                  selected={chromaticOctave === value}
                  onPress={() => selectOctave(value)}
                />
              </View>
            ))}
          </View>
        </Sheet>
      )}
      {chooseCalibration && (
        <Sheet
          musical
          title={t("TunerCalibration")}
          onClose={() => setChooseCalibration(false)}
        >
          <Text style={styles.octaveHint}>{t("CalibrationHint")}</Text>
          <View style={styles.calibrationRow}>
            {[432, 440, 442].map((value) => (
              <Action
                key={value}
                label={`A4 · ${value} Hz`}
                selected={tunerReference === value}
                onPress={() => applyReference(value)}
              />
            ))}
          </View>
          <TextInput
            accessibilityLabel={t("ReferenceFrequency")}
            value={referenceInput}
            onChangeText={setReferenceInput}
            keyboardType="number-pad"
            maxLength={3}
            selectTextOnFocus
            style={styles.frequencyInput}
          />
          <Action
            primary
            label={t("ApplyCalibration")}
            disabled={
              !/^\d{3}$/.test(referenceInput) ||
              Number(referenceInput) < 400 ||
              Number(referenceInput) > 480
            }
            onPress={() => applyReference(Number(referenceInput))}
          />
        </Sheet>
      )}
      {chooseTuning && <TuningSheet onClose={() => setChooseTuning(false)} />}
      {captureFailed &&
        active &&
        painted &&
        backgroundReady &&
        !renderError && (
          <View style={styles.renderError}>
            <Text accessibilityRole="alert" style={styles.octaveHint}>
              {t("TunerCaptureUnavailable")}
            </Text>
            <Action
              label={t("Retry")}
              onPress={() => setCaptureAttempt((value) => value + 1)}
            />
          </View>
        )}
      {renderError && (
        <View style={styles.renderError} onLayout={reportReady}>
          <Text style={styles.octaveHint}>{t("ErrorStartingApp")}</Text>
          <Action
            label={t("Retry")}
            onPress={() => {
              setLoadedBackground("");
              setPainted(false);
              setStringsReady(false);
              setDialReady(false);
              setChromaticReady(false);
              setControlsReady(false);
              setRenderError(false);
              setRenderAttempt((value) => value + 1);
            }}
          />
        </View>
      )}
    </View>
  );
};
const styles = StyleSheet.create({
  accessibleReading: { position: "absolute" },
  accessibleString: { position: "absolute", top: 15, height: 50 },
  referenceOptions: {
    position: "absolute",
    borderRadius: 24,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: palette.playPanel.edge
  },
  referenceContent: { padding: 7, flexDirection: "row" },
  referenceNote: {
    flex: 1,
    minWidth: 0,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 12,
    borderWidth: 1,
    borderColor: palette.colors.transparent
  },
  referenceLabel: {
    fontSize: 13,
    color: palette.playPanel.highlight,
    fontWeight: "600"
  },
  selectedReference: { borderColor: palette.playPanel.highlight },
  detectedReference: { backgroundColor: palette.playPanel.accent },
  detectedReferenceLabel: { color: palette.gold.ink },
  calibrationRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  frequencyInput: {
    minHeight: 52,
    borderWidth: 1,
    borderColor: palette.glass.edge,
    borderRadius: 16,
    color: palette.gold.top,
    textAlign: "center",
    fontSize: 24,
    padding: 10
  },
  hidden: { opacity: 0 },
  renderError: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
    gap: 16,
    backgroundColor: palette.glass.control
  },
  octaveButton: {
    position: "absolute",
    minHeight: 44,
    borderRadius: 28,
    overflow: "hidden",
    flexDirection: "row",
    gap: 6,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: palette.glass.control,
    borderWidth: 1,
    borderColor: palette.glass.edge
  },
  octaveInset: {
    position: "absolute",
    top: 1,
    bottom: 1,
    left: 1,
    right: 1,
    borderRadius: 27,
    backgroundColor: palette.glass.control
  },
  octaveLabel: { color: palette.gold.top, fontSize: 15, fontWeight: "600" },
  octaveHint: { color: palette.glass.muted, fontSize: 16, lineHeight: 24 },
  octaveChoices: { flexDirection: "row", flexWrap: "wrap", gap: 12 },
  octaveChoice: { width: "47%" },
  flex: { flex: 1 },
  controls: { ...StyleSheet.absoluteFillObject },
  container: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    overflow: "hidden"
  }
});
export default Tuner;
