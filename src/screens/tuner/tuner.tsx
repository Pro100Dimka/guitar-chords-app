// src/tuner/Tuner.tsx
import React, {
  FC,
  Dispatch,
  SetStateAction,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from "react";
import { createStore, useStore, type StoreApi } from "zustand";
import MicrophoneStream, { AudioBufferEvent } from "./MicrophoneStream";
import {
  AlphaType,
  Canvas,
  CanvasRef,
  ColorType
} from "@shopify/react-native-skia";
import {
  type SharedValue,
  useSharedValue,
  withTiming
} from "react-native-reanimated";
import Strings from "./strings";
import GuitarSurface from "../../components/guitar-surface";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { guitarLayout } from "./guitar-layout";
import NoteIndicator from "./note-indicator";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { runOnJS, scheduleOnUI } from "react-native-worklets";
import {
  stringAttackStrength,
  stringHapticIntensity,
  stringReleaseDistance,
  stringSweepStrength
} from "../play/string-touch";
import { INote, ITunerConfig } from "@/@interfaces";
import {
  AppState,
  Dimensions,
  Platform,
  View,
  StyleSheet,
  Pressable,
  ScrollView,
  useWindowDimensions
} from "react-native";
import { TextInput } from "../../components/fields/themed-text-input";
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

function showTunerPluck(
  plucks: SharedValue<number[]>,
  pluckLevels: SharedValue<number[]>,
  index: number,
  strength: number
) {
  "worklet";
  const counts = [...plucks.value];
  const levels = [...pluckLevels.value];
  counts[index] = (counts[index] ?? 0) + 1;
  levels[index] = 0.4 + 0.6 * strength;
  pluckLevels.value = levels;
  plucks.value = counts;
}

// Keep the last UI targets on JS. Reading shared values here can block on
// the UI thread, and even identical writes schedule work on that thread.
const initialMeasurement = {
  key: "",
  since: 0,
  lastFrame: 0,
  confirmed: "",
  outsideSince: 0,
  ignoreUntil: 0,
  level: undefined as number | undefined,
  displayed: null as INote | null,
  progress: 0
};

const Tuner: FC<{ active: boolean; visible?: boolean }> = ({
  active,
  visible = true
}) => {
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
  const octaveRef = useRef(chromaticOctave);
  octaveRef.current = chromaticOctave;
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
  const tunerForeground = useRef(true);
  const referenceWarmup = useRef<AbortController | null>(null);
  const referenceTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined
  );
  const [chooseOctave, setChooseOctave] = useState(false);
  const customTuning = usePreferences((state) => state.customTuning);
  const tuning = usePreferences((state) => state.tuning);
  const [chooseTuning, setChooseTuning] = useState(false);
  const fill = useSharedValue(0);
  const fillKey = useSharedValue("");
  const tuningState = useRef({ ...initialMeasurement });
  const cueTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const selectedString = usePreferences((state) => state.stringIndex);
  const instrument = usePreferences((state) => state.instrument);
  const autoDetect = usePreferences((state) => state.autoDetect);
  const { width, height } = Dimensions.get("window");
  const [layout, setLayout] = useState({ width, height });
  const guitarHaptics = usePreferences((state) => state.guitarHaptics);
  const hapticStrength = usePreferences((state) => state.guitarHapticStrength);
  const tension = usePreferences((state) => state.guitarTension);
  const sensitivity = usePreferences((state) => state.guitarSensitivity);
  const rms = useSharedValue(0);
  const pluckLevels = useSharedValue<number[]>([]);
  const stringBends = useSharedValue<number[]>([]);
  const plucks = useSharedValue<number[]>([]);
  const note = useSharedValue<INote | null>(null);
  const [readings] = useState(() =>
    createStore<ReadingState>(() => ({ accessible: null, detected: null }))
  );
  const setAccessibleReading = useCallback(
    (next: INote | null) => {
      const { accessible: previous, detected } = readings.getState();
      const name = next?.name ?? null;
      const unchanged =
        previous === next ||
        (previous &&
          next &&
          previous.name === next.name &&
          previous.octave === next.octave &&
          previous.direction === next.direction &&
          previous.pitch.toFixed(1) === next.pitch.toFixed(1));
      if (unchanged && detected === name) return;
      readings.setState({
        accessible: unchanged ? previous : next,
        detected: name
      });
    },
    [readings]
  );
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
  const chromaticMode = useRef(isChromatic);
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
    const hole = (
      isChromatic
        ? chromaticLayout(layout.width, chromaticHeight)
        : guitarLayout(layout.width, layout.height)
    ).hole;
    const probe = {
      x: hole.x + hole.width / 2,
      y: hole.y + hole.height / 2,
      width: 1,
      height: 1
    };
    const capture = async () => {
      try {
        if (!canvas.current) throw new Error("Tuner canvas unavailable");
        // Read back only the region used to validate the first frame.
        const image = await canvas.current.makeImageSnapshotAsync(probe);
        let visible = false;
        try {
          const pixels = image.readPixels(0, 0, {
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
  const guitar = useMemo(
    () => guitarLayout(stageWidth, layout.height),
    [stageWidth, layout.height]
  );
  useEffect(() => {
    if (!active) return;
    MicrophoneStream.setKeepAwake(true, "tuner");
    return () => {
      MicrophoneStream.setKeepAwake(false, "tuner");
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
  // A queued gesture may still refer to a previous visit or tuning.
  const previewContext = useMemo(
    () =>
      active
        ? {
            strings,
            isChromatic,
            chromaticOctave,
            referenceNote,
            tunerReference
          }
        : null,
    [
      active,
      strings,
      isChromatic,
      chromaticOctave,
      referenceNote,
      tunerReference
    ]
  );
  const committedPreviewContext = useRef<typeof previewContext>(null);
  useLayoutEffect(() => {
    committedPreviewContext.current = previewContext;
    return () => {
      committedPreviewContext.current = null;
    };
  }, [previewContext]);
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
    referenceWarmup.current = controller;
    const notes = isChromatic
      ? [((chromaticOctave ?? 4) + 1) * 12 + noteNames.indexOf(referenceNote)]
      : (strings ?? []).map(
          (string) => (string.octave + 1) * 12 + noteNames.indexOf(string.name)
        );
    const selectedIndex = usePreferences.getState().stringIndex ?? 0;
    if (!isChromatic && selectedIndex > 0 && selectedIndex < notes.length) {
      const [selectedMidi] = notes.splice(selectedIndex, 1);
      notes.unshift(selectedMidi);
    }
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
    }, 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
      if (referenceWarmup.current === controller)
        referenceWarmup.current = null;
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
  const previewReference = isChromatic ? tunerReference : 440;
  const previewUntil = useRef(0);
  const lastPreviewedString = useRef<number | undefined>(undefined);
  const stopReference = useCallback(() => {
    const preview = pendingPreview.current;
    const string = lastPreviewedString.current;
    pendingPreview.current = null;
    lastPreviewedString.current = undefined;
    preview?.abort();
    previewUntil.current = Math.min(previewUntil.current, Date.now() + 180);
    if (referenceTimer.current !== undefined)
      clearTimeout(referenceTimer.current);
    referenceTimer.current = undefined;
    if (string !== undefined) performanceAudio.stopGuitarString(string);
    else if (preview) performanceAudio.stopPlayback();
    setReferencePlaying(false);
  }, []);
  const resetMeasurement = useCallback(() => {
    note.value = null;
    readingUpdatedAt.current = 0;
    setAccessibleReading(null);
    tuningState.current = { ...initialMeasurement };
    fill.value = 0;
    fillKey.value = "";
    if (cueTimer.current !== undefined) clearTimeout(cueTimer.current);
  }, [note, setAccessibleReading, fill, fillKey]);
  const activeTargets = useRef(stringNotes);
  useLayoutEffect(() => {
    activeTargets.current = stringNotes;
    resetMeasurement();
  }, [
    active,
    stringNotes,
    selectedString,
    isChromatic,
    chromaticOctave,
    previewReference,
    resetMeasurement
  ]);
  useEffect(() => {
    if (!active) return;
    MicrophoneStream.setTargetNotes(stringNotes ?? []);
  }, [active, stringNotes]);
  useLayoutEffect(() => {
    chromaticMode.current = isChromatic;
    signal.value = [];
    if (isChromatic) plucks.value = [];
  }, [isChromatic, signal, plucks]);
  // Opening Android's audio input can stall the display. Let the verified
  // canvas reach the screen before starting capture, including on refocus.
  const captureActive = active && (Platform.OS !== "android" || painted);
  useEffect(() => {
    setCaptureFailed(false);
    if (!captureActive) {
      setAccessibleReading(null);
      note.value = null;
      rms.value = 0;
      signal.value = [];
      plucks.value = [];
      return;
    }
    setAccessibleReading(null);
    readingUpdatedAt.current = 0;
    let lastBufferAt = Date.now();
    let captureState: "running" | "recovering" | "failed" | "stopped" =
      "running";
    let attempts = 0;
    let nextAttemptAt = 0;
    let lastSignalAt = -Infinity;
    let emptySignal = true;
    let lastSpectrum = spectrumRef.current;
    let queuedSignal: AudioBufferEvent | undefined;
    let signalTimer: ReturnType<typeof setTimeout> | undefined;
    const clearQueuedSignal = () => {
      clearTimeout(signalTimer);
      signalTimer = undefined;
      queuedSignal = undefined;
    };
    const drawSignal = (input: AudioBufferEvent, now: number) => {
      clearQueuedSignal();
      if (
        captureState === "stopped" ||
        !tunerForeground.current ||
        !chromaticMode.current
      )
        return;
      lastSignalAt = now;
      lastSpectrum = spectrumRef.current;
      if (emptySignal && !input.samples?.length) return;
      emptySignal = !input.samples?.length;
      signal.value = signalLevels(
        input.samples ?? [],
        input.sampleRate ?? 44100,
        lastSpectrum
      );
    };
    const id = MicrophoneStream.addListener((input: AudioBufferEvent) => {
      if (captureState === "stopped" || !tunerForeground.current) return;
      const chromatic = chromaticMode.current;
      const now = Date.now();
      if (captureState === "failed") {
        captureState = "running";
        attempts = 0;
        nextAttemptAt = 0;
        lastBufferAt = now;
        scheduleRecovery();
        setCaptureFailed(false);
      }
      const calibrated = chromatic
        ? calibratedNote(input.pitch, referenceRef.current)
        : null;
      const buffer = chromatic
        ? {
            ...input,
            note: calibrated?.name ?? "Silence",
            octave: calibrated?.octave ?? 0,
            refFreq: calibrated?.refFreq ?? 0,
            direction: calibrated?.direction ?? ("=" as const)
          }
        : input;
      if (chromatic) {
        const wait = 16 - (now - lastSignalAt);
        if (
          spectrumRef.current !== lastSpectrum ||
          now < lastSignalAt ||
          wait <= 0
        ) {
          drawSignal(input, now);
        } else {
          queuedSignal = input;
          signalTimer ??= setTimeout(() => {
            if (queuedSignal) drawSignal(queuedSignal, Date.now());
          }, wait);
        }
      }
      lastBufferAt = now;
      if (captureState === "running" && lastBufferAt - nextAttemptAt > 10000)
        attempts = 0;
      // A native frame queued before a tuning change may still target the old string.
      const targets = activeTargets.current;
      if (
        !chromatic &&
        buffer.pitch > 0 &&
        targets?.length &&
        !targets.some(
          ({ name, octave }) => name === buffer.note && octave === buffer.octave
        )
      )
        return;
      const state = tuningState.current;
      // Keep the gauge still below the tuner's existing signal threshold.
      // The detector and chromatic waveform still receive the raw input.
      const audible = buffer.rms > 0.003;
      const level = audible ? buffer.rms : 0;
      if (state.level !== level) {
        state.level = level;
        rms.value = level;
      }
      const cents =
        buffer.pitch > 0 && buffer.refFreq > 0
          ? 1200 * Math.log2(buffer.pitch / buffer.refFreq)
          : NaN;
      const valid = Number.isFinite(cents) && audible;
      const octave = octaveRef.current;
      if (chromatic && octave !== null && buffer.octave !== octave) {
        if (valid && state.key) {
          resetMeasurement();
        } else {
          if (state.displayed) {
            state.displayed = null;
            note.value = null;
          }
          readingUpdatedAt.current = 0;
          setAccessibleReading(null);
        }
        return;
      }
      const key = `${buffer.note}${buffer.octave}`;
      if (now < Math.max(state.ignoreUntil, previewUntil.current)) return;
      if (now - readingUpdatedAt.current >= 1000) {
        // Silence must not consume the next pitch announcement.
        readingUpdatedAt.current = valid ? now : 0;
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
      } else if (chromatic) {
        // Only screen reader announcements are throttled, not the note highlight.
        const detected = valid ? buffer.note : null;
        if (readings.getState().detected !== detected)
          readings.setState({ detected });
      }
      if (valid && state.key !== key) {
        state.key = key;
        state.since = 0;
        state.confirmed = "";
        state.outsideSince = 0;
        fillKey.value = key;
        state.progress = 0;
        fill.value = 0;
      }
      if (valid && Math.abs(cents) <= 5) {
        if (!state.since || now - state.lastFrame > 220) state.since = now;
        state.outsideSince = 0;
        const progress =
          state.confirmed === key ? 1 : Math.min(1, (now - state.since) / 1100);
        if (state.progress !== progress) {
          state.progress = progress;
          fill.value = withTiming(progress, { duration: 90 });
        }
        if (progress === 1 && state.confirmed !== key) {
          state.confirmed = key;
          if (
            usePreferences.getState().instrument === "guitar" &&
            usePreferences.getState().tunerSound
          ) {
            state.ignoreUntil = now + 950;
            cueTimer.current = setTimeout(() => {
              if (
                !tunerForeground.current ||
                !usePreferences.getState().tunerSound
              ) {
                // No cue will reach the microphone, so accept the next string.
                state.ignoreUntil = 0;
                return;
              }
              performanceAudio.success();
            }, 110);
          }
        }
      } else {
        state.since = 0;
        if (valid && Math.abs(cents) > 12) {
          if (!state.outsideSince) state.outsideSince = now;
          if (now - state.outsideSince >= 450) state.confirmed = "";
        }
        if (!state.confirmed && state.progress !== 0) {
          state.progress = 0;
          fill.value = withTiming(0, { duration: 180 });
        }
      }
      state.lastFrame = now;
      const previous = state.displayed;
      if (
        previous &&
        previous.name === buffer.note &&
        previous.refFreq === buffer.refFreq &&
        previous.direction === buffer.direction &&
        previous.octave === buffer.octave &&
        previous.pitch === buffer.pitch
      )
        return;
      state.displayed = {
        name: buffer.note,
        refFreq: buffer.refFreq,
        direction: buffer.direction,
        octave: buffer.octave,
        pitch: buffer.pitch
      };
      note.value = state.displayed;
    });
    // Buffer callbacks only move the deadline. Do not recreate a native
    // timer at audio frequency or poll while waiting for a restart.
    let recoveryTimer: ReturnType<typeof setTimeout> | undefined;
    const remaining = () =>
      Math.max(lastBufferAt + 3000, nextAttemptAt) - Date.now();
    function scheduleRecovery() {
      if (captureState !== "running" || !tunerForeground.current) return;
      clearTimeout(recoveryTimer);
      recoveryTimer = setTimeout(checkRecovery, Math.max(0, remaining()));
    }
    function checkRecovery() {
      recoveryTimer = undefined;
      if (captureState !== "running" || !tunerForeground.current) return;
      if (remaining() > 0) return scheduleRecovery();
      resetMeasurement();
      rms.value = 0;
      signal.value = [];
      clearQueuedSignal();
      if (attempts >= 3) {
        captureState = "failed";
        setCaptureFailed(true);
        console.warn("Microphone recovery exhausted");
        return;
      }
      captureState = "recovering";
      attempts++;
      void Promise.resolve()
        .then(() =>
          captureState === "stopped" || !tunerForeground.current
            ? undefined
            : MicrophoneStream.restartRecording()
        )
        .then(
          (started) => {
            if (captureState === "stopped") return;
            captureState = "running";
            if (started === undefined) {
              attempts--;
              nextAttemptAt = Date.now() + 1500;
              return;
            }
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
        )
        .then(scheduleRecovery);
    }
    tunerForeground.current =
      AppState.currentState !== "background" &&
      AppState.currentState !== "inactive";
    let started = false;
    let startFrame: number | undefined;
    const start = () => {
      startFrame = undefined;
      if (captureState === "stopped" || !tunerForeground.current || started)
        return;
      started = true;
      lastBufferAt = Date.now();
      try {
        MicrophoneStream.startRecording();
      } catch (error) {
        console.warn("Microphone start failed", error);
      }
      scheduleRecovery();
    };
    if (Platform.OS === "android") {
      startFrame = requestAnimationFrame(() => {
        startFrame = requestAnimationFrame(start);
      });
    } else start();
    const subscription = AppState.addEventListener("change", (state) => {
      tunerForeground.current = state === "active";
      if (tunerForeground.current) {
        if (started) scheduleRecovery();
        else if (startFrame === undefined) start();
      } else {
        clearTimeout(recoveryTimer);
        stopReference();
      }
    });
    return () => {
      captureState = "stopped";
      if (startFrame !== undefined) cancelAnimationFrame(startFrame);
      subscription.remove();
      clearTimeout(recoveryTimer);
      clearQueuedSignal();
      if (cueTimer.current !== undefined) clearTimeout(cueTimer.current);
      MicrophoneStream.removeListener(id);
      if (started) MicrophoneStream.stopRecording();
    };
  }, [
    captureActive,
    note,
    rms,
    plucks,
    fill,
    fillKey,
    signal,
    captureAttempt,
    readings,
    stopReference,
    resetMeasurement,
    setAccessibleReading
  ]);
  const stringTouch = useSharedValue<{
    id: number;
    index: number;
    x: number;
    lastX: number;
    time: number;
    played: boolean;
  } | null>(null);
  useEffect(() => {
    if (active && !isChromatic && guitarHaptics)
      performanceAudio.prepareGuitarHaptics();
  }, [active, isChromatic, guitarHaptics]);
  const selectString = useCallback(
    (index: number, strength = stringAttackStrength(0.65, sensitivity)) => {
      if (
        !tunerForeground.current ||
        !previewContext ||
        committedPreviewContext.current !== previewContext
      )
        return;
      const string = strings?.[index];
      if (!string) return;
      resetMeasurement();
      rms.value = 0;
      previewUntil.current = Date.now() + 3100;
      pendingPreview.current?.abort();
      const preview = new AbortController();
      pendingPreview.current = preview;
      if (
        lastPreviewedString.current !== undefined &&
        lastPreviewedString.current !== index
      )
        performanceAudio.stopGuitarString(lastPreviewedString.current);
      lastPreviewedString.current = index;
      playGuitar(
        [(string.octave + 1) * 12 + noteNames.indexOf(string.name)],
        440,
        preview.signal,
        {
          string: index,
          gain: 0.24 + 0.76 * Math.pow(strength, 0.7),
          onAttack: () =>
            scheduleOnUI(showTunerPluck, plucks, pluckLevels, index, strength),
          haptics: guitarHaptics
            ? stringHapticIntensity(
                hapticStrength,
                strength,
                Platform.OS === "ios"
              )
            : 0
        }
      );
      referenceWarmup.current?.abort();
      usePreferences
        .getState()
        .update({ stringIndex: index, autoDetect: false });
    },
    [
      sensitivity,
      previewContext,
      strings,
      resetMeasurement,
      rms,
      plucks,
      pluckLevels,
      guitarHaptics,
      hapticStrength
    ]
  );
  const stringCount = strings?.length ?? 0;
  const spacing = guitar.stringWidth / Math.max(1, stringCount - 1);
  const pluckGesture = useMemo(
    () =>
      Gesture.Manual()
        .enabled(active && !isChromatic)
        .onTouchesDown(({ changedTouches }, manager) => {
          "worklet";
          if (stringTouch.value) return;
          const touch = changedTouches[0];
          if (!touch || !stringCount) return;
          const index = Math.round((touch.x - guitar.stringLeft) / spacing);
          if (
            index < 0 ||
            index >= stringCount ||
            touch.y < 0 ||
            touch.y > Math.min(layout.height, guitar.stringBottom + 10)
          ) {
            manager.fail();
            return;
          }
          stringTouch.value = {
            id: touch.id,
            index,
            x: touch.x,
            lastX: touch.x,
            time: Date.now(),
            played: false
          };
          manager.begin();
          manager.activate();
        })
        .onTouchesMove(({ changedTouches }) => {
          "worklet";
          const start = stringTouch.value;
          if (!start || start.played) return;
          const touch = changedTouches.find(({ id }) => id === start.id);
          if (!touch) return;
          const distance = touch.x - start.x;
          const time = Date.now();
          if (Math.abs(distance) < spacing * stringReleaseDistance(tension)) {
            const offsets = [...stringBends.value];
            offsets[start.index] = Math.max(-16, Math.min(16, distance));
            stringBends.value = offsets;
            stringTouch.value = { ...start, lastX: touch.x, time };
            return;
          }
          stringBends.value = [];
          stringTouch.value = { ...start, played: true };
          runOnJS(selectString)(
            start.index,
            stringSweepStrength(
              touch.x - start.lastX,
              time - start.time,
              sensitivity
            )
          );
        })
        .onTouchesUp(({ changedTouches }, manager) => {
          "worklet";
          const start = stringTouch.value;
          if (!start) return;
          const touch = changedTouches.find(({ id }) => id === start.id);
          if (!touch) return;
          stringBends.value = [];
          if (!start.played) {
            const distance = touch.x - start.x;
            const strength =
              Math.abs(distance) >= spacing * stringReleaseDistance(tension)
                ? stringSweepStrength(
                    touch.x - start.lastX,
                    Date.now() - start.time,
                    sensitivity
                  )
                : undefined;
            runOnJS(selectString)(start.index, strength);
          }
          stringTouch.value = null;
          manager.end();
        })
        .onFinalize(() => {
          "worklet";
          stringTouch.value = null;
          stringBends.value = [];
        }),
    [
      active,
      isChromatic,
      stringTouch,
      stringCount,
      guitar,
      spacing,
      layout.height,
      tension,
      stringBends,
      selectString,
      sensitivity
    ]
  );

  const currString = stringNotes?.length === 1 ? stringNotes[0] : null;
  // Skia submits a new scene when the children change. Live readings
  // already reach the canvas through shared values.
  const scene = useMemo(
    () =>
      !isChromatic ? (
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
            pluckLevels={pluckLevels}
            bends={stringBends}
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
      ),
    [
      isChromatic,
      markDialReady,
      note,
      fill,
      rms,
      currString,
      stageWidth,
      layout.height,
      labelInset,
      markStringsReady,
      plucks,
      pluckLevels,
      stringBends,
      fillKey,
      strings,
      markChromaticReady,
      signal,
      chromaticHeight
    ]
  );
  const octaveLayout = chromaticLayout(stageWidth, chromaticHeight);
  const readingFrame = isChromatic ? octaveLayout.hole : guitar.hole;
  const selectOctave = (value: number | null) => {
    stopReference();
    tuningState.current.displayed = null;
    note.value = null;
    usePreferences.getState().update({ chromaticOctave: value });
    setChooseOctave(false);
  };
  useLayoutEffect(() => {
    if (active) return stopReference;
  }, [active, isChromatic, stopReference]);
  useLayoutEffect(() => {
    stopReference();
  }, [chromaticOctave, tuning, customTuning, previewReference, stopReference]);
  const playReference = () => {
    if (
      !tunerForeground.current ||
      !previewContext ||
      committedPreviewContext.current !== previewContext
    )
      return;
    if (referenceTimer.current !== undefined) {
      stopReference();
      return;
    }
    const name = referenceNote;
    const octave = chromaticOctave ?? 4;
    previewUntil.current = Date.now() + 3300;
    resetMeasurement();
    pendingPreview.current?.abort();
    const preview = new AbortController();
    pendingPreview.current = preview;
    playGuitar(
      [(octave + 1) * 12 + noteNames.indexOf(name)],
      tunerReference,
      preview.signal
    );
    referenceWarmup.current?.abort();
    setReferencePlaying(true);
    referenceTimer.current = setTimeout(() => {
      if (pendingPreview.current === preview) stopReference();
    }, 3100);
  };
  const applyReference = (value: number) => {
    if (!Number.isInteger(value) || value < 400 || value > 480) return;
    stopReference();
    resetMeasurement();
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
        hidden={!visible}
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
          <GestureDetector gesture={pluckGesture}>
            <Canvas
              key={renderAttempt}
              ref={canvas}
              style={styles.flex}
              accessible={false}
            >
              {scene}
            </Canvas>
          </GestureDetector>
          <TunerMeasurement
            active={active}
            readings={readings}
            frame={readingFrame}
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
              <ReferenceNotes
                readings={readings}
                layout={octaveLayout}
                referenceNote={referenceNote}
                onSelect={(name) => {
                  stopReference();
                  setReferenceNote(name);
                }}
              />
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
                <Text style={styles.octaveLabel}>
                  {t("OctaveButton", { value: chromaticOctave ?? t("Auto") })}
                </Text>
                <MaterialCommunityIcons
                  name="chevron-down"
                  size={18}
                  color={palette.playPanel.highlight}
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
          compact
          maxWidth={380}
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
          compact
          maxWidth={380}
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
type ReadingState = { accessible: INote | null; detected: string | null };
type ReadingStore = StoreApi<ReadingState>;

function TunerMeasurement({
  active,
  readings,
  frame
}: {
  active: boolean;
  readings: ReadingStore;
  frame: { x: number; y: number; width: number; height: number };
}) {
  const { t } = useTranslation();
  const accessibleReading = useStore(readings, (state) => state.accessible);
  return (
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
          left: frame.x,
          top: frame.y,
          width: frame.width,
          height: frame.height
        }
      ]}
    />
  );
}

function ReferenceNotes({
  readings,
  layout,
  referenceNote,
  onSelect
}: {
  readings: ReadingStore;
  layout: ReturnType<typeof chromaticLayout>;
  referenceNote: string;
  onSelect: (name: string) => void;
}) {
  const { t } = useTranslation();
  const detected = useStore(readings, (state) => state.detected);
  return (
    <View
      style={[
        styles.referenceOptions,
        {
          top: layout.panelTop,
          left: layout.panelLeft,
          width: layout.panelWidth,
          height: layout.panelHeight
        }
      ]}
    >
      <View style={styles.referenceContent}>
        {noteNames.map((name) => (
          <Pressable
            key={name}
            accessibilityRole="button"
            accessibilityLabel={t("ReferenceNote", { note: name })}
            accessibilityState={{ selected: referenceNote === name }}
            onPress={() => onSelect(name)}
            style={[
              styles.referenceNote,
              {
                height: layout.rowHeight
              },
              detected === name && styles.detectedReference,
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
                  fontSize: Math.min(13, Math.max(8, layout.cellWidth * 0.5))
                },
                detected === name && styles.detectedReferenceLabel
              ]}
            >
              {name}
            </Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  accessibleReading: { position: "absolute" },
  accessibleString: { position: "absolute", top: 15, height: 50 },
  referenceOptions: {
    position: "absolute",
    borderRadius: 20,
    overflow: "hidden",
    backgroundColor: palette.playPanel.background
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
    backgroundColor: palette.playPanel.background,
    borderWidth: 1,
    borderColor: palette.playPanel.edge
  },
  octaveLabel: {
    color: palette.playPanel.highlight,
    fontSize: 15,
    fontWeight: "600"
  },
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
