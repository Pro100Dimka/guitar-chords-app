import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from "react";
import {
  Alert,
  AppState,
  NativeModules,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  useWindowDimensions,
  View
} from "react-native";
import LinearGradient from "react-native-linear-gradient";
import MaterialCommunityIcons from "react-native-vector-icons/MaterialCommunityIcons";
import { Canvas } from "@shopify/react-native-skia";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { useSharedValue } from "react-native-reanimated";
import { runOnJS } from "react-native-worklets";
import { useIsFocused } from "@react-navigation/native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useTranslation } from "react-i18next";
import Text from "../../components/styled-text";
import { Action, Diagram, Sheet } from "../song/tools";
import Strings from "../tuner/strings";
import GuitarSurface from "../../components/guitar-surface";
import guitar from "../tuner/config/guitar-classic";
import { guitarLayout, guitarStringSpan } from "../tuner/guitar-layout";
import { noteNames } from "../tuner/tunings";
import MicrophoneStream from "../tuner/MicrophoneStream";
import { chordShapeOptions, guitarMidi } from "../song/chords";
import {
  recordedChordFrets,
  selectedChordShape
} from "../../components/acoustic-player";
import { preparedGuitarWave, warmGuitar } from "../../components/guitar-audio";
import {
  GuitarTake,
  GUITAR_TAKE_LIMIT_MS,
  saveGuitarTake
} from "../../components/guitar-take";
import { performanceAudio } from "../../components/performance-audio";
import { usePreferences } from "../../components/preferences";
import type { INote } from "../../@interfaces";
import palette from "../../theme/palette";
import type { TabNote } from "../../components/tablature";
import { TablaturePanel } from "./tablature-panel";
import { TablatureLibrary } from "./tablature-library";
import { TablaturePractice } from "./tablature-practice";
import { useTablature } from "./use-tablature";
import { useTablatureSession } from "./use-tablature-session";
import { GuitarZoom } from "./guitar-zoom";
import { playControlsLayout, playChordLayout } from "./controls-layout";
import ReorderableChord from "./reorderable-chord";
import { chordDropIndex, reorderChords } from "./chord-order";
import SongRecorder from "../song/recorder";
import { playRecordingsSong } from "../../components/play-recordings";

const chordFamilies = ["", "7", "m7", "maj7", "sus2", "sus4", "5"];
const chordRoots = Object.keys(recordedChordFrets).filter(
  (name) => !name.endsWith("m")
);

export default function PlayGuitar() {
  const { t } = useTranslation();
  const focused = useIsFocused();
  const screenSize = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const savedZoom = usePreferences((state) => state.playGuitarZoom);
  const savePreferences = usePreferences((state) => state.update);
  const [zoom, setZoom] = useState(savedZoom);
  const [zoomAdjusting, setZoomAdjusting] = useState(false);
  const [zoomOpen, setZoomOpen] = useState(false);
  useEffect(() => setZoom(savedZoom), [savedZoom]);
  const commitZoom = useCallback(
    (value: number) => {
      setZoom(value);
      savePreferences({ playGuitarZoom: value });
    },
    [savePreferences]
  );
  const [foreground, setForeground] = useState(
    AppState.currentState === "active"
  );
  const [layout, setLayout] = useState({ width: 0, height: 0 });
  const [dockHeight, setDockHeight] = useState(168);
  const controlsLayout = playControlsLayout(
    layout.height - insets.top,
    dockHeight
  );
  const [chordControlWidth, setChordControlWidth] = useState(0);
  const chordLayout = playChordLayout(
    chordControlWidth || Math.max(120, (layout.width || screenSize.width) - 144)
  );
  const [tabToolsOpen, setTabToolsOpen] = useState(false);
  const [progression, setProgression] = useState(["Am", "C", "G", "Em"]);
  const [selected, setSelected] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [metronome, setMetronome] = useState(false);
  const [shapes, setShapes] = useState<Record<string, number>>({});
  const [fingeringChord, setFingeringChord] = useState<string | null>(null);
  const [shapePage, setShapePage] = useState(0);
  const [tempo, setTempo] = useState(80);
  const [tempoInput, setTempoInput] = useState("80");
  const [beats, setBeats] = useState(4);
  const [pattern, setPattern] = useState<Record<number, number> | null>(null);
  const [patternStep, setPatternStep] = useState<number | null>(null);
  const [picker, setPicker] = useState(false);
  const [chordFamily, setChordFamily] = useState("");
  const [settings, setSettings] = useState(false);
  const [recordMenu, setRecordMenu] = useState(false);
  const [audioSongId, setAudioSongId] = useState<number | null>(null);
  const [audioOpen, setAudioOpen] = useState(false);
  const [guitarRecording, setGuitarRecording] = useState(false);
  const guitarTake = useRef<GuitarTake | null>(null);
  const savingGuitar = useRef(false);
  const [openingAudio, setOpeningAudio] = useState(false);
  const chordScroll = useRef<ScrollView>(null);
  const chordFrames = useRef<Array<{ x: number; width: number }>>([]);
  const chordViewport = useRef({ width: 0, content: 0, offset: 0 });
  const chordDrag = useRef<{
    from: number;
    offset: number;
    translation: number;
  } | null>(null);
  const [draggingChord, setDraggingChord] = useState(false);
  const chordScrollDelta = useSharedValue(0);
  const reorderCurrent = useRef({ progression, selected, pattern });
  reorderCurrent.current = { progression, selected, pattern };
  const moveChord = useCallback((from: number, to: number) => {
    const current = reorderCurrent.current;
    const next = reorderChords(
      current.progression,
      current.selected,
      current.pattern,
      from,
      to
    );
    setProgression(next.chords);
    setSelected(next.selected);
    setPattern(next.pattern);
    setPlaying(false);
  }, []);
  const beginChordDrag = useCallback(
    (from: number) => {
      chordScrollDelta.value = 0;
      chordDrag.current = {
        from,
        offset: chordViewport.current.offset,
        translation: 0
      };
      setDraggingChord(true);
      setPlaying(false);
    },
    [chordScrollDelta]
  );
  const updateChordDrag = useCallback((translation: number) => {
    if (chordDrag.current) chordDrag.current.translation = translation;
  }, []);
  const finishChordDrag = useCallback(() => {
    chordDrag.current = null;
    chordScrollDelta.value = 0;
    setDraggingChord(false);
  }, [chordScrollDelta]);
  const dropChord = useCallback(
    (translation: number) => {
      const drag = chordDrag.current;
      if (!drag) return;
      const centers = chordFrames.current
        .slice(0, reorderCurrent.current.progression.length)
        .map((frame) => frame.x + frame.width / 2);
      const to = chordDropIndex(
        centers,
        drag.from,
        translation + chordViewport.current.offset - drag.offset
      );
      moveChord(drag.from, to);
    },
    [moveChord]
  );
  useEffect(() => {
    if (!draggingChord) return;
    const timer = setInterval(() => {
      const drag = chordDrag.current;
      const frame = drag && chordFrames.current[drag.from];
      if (!drag || !frame) return;
      const viewport = chordViewport.current;
      const finger = frame.x + frame.width / 2 + drag.translation - drag.offset;
      const direction = finger < 36 ? -1 : finger > viewport.width - 36 ? 1 : 0;
      const offset = Math.max(
        0,
        Math.min(
          Math.max(0, viewport.content - viewport.width),
          viewport.offset + direction * 8
        )
      );
      if (offset === viewport.offset) return;
      viewport.offset = offset;
      chordScrollDelta.value = offset - drag.offset;
      chordScroll.current?.scrollTo({ x: offset, animated: false });
    }, 32);
    return () => clearInterval(timer);
  }, [draggingChord, chordScrollDelta]);
  useEffect(() => {
    if (!focused || !foreground) finishChordDrag();
  }, [focused, foreground, finishChordDrag]);
  const [tabNotes, setTabNotes] = useState<TabNote[]>([]);
  const [practiceOpen, setPracticeOpen] = useState(false);
  const [audioInterruption, setAudioInterruption] = useState(0);
  const plucks = useSharedValue<number[]>([]);
  const rms = useSharedValue(0);
  const fill = useSharedValue(0);
  const fillKey = useSharedValue("");
  const note = useSharedValue<INote | null>(null);
  const touches = useSharedValue<Record<number, { x: number; first: number }>>(
    {}
  );
  const chord = progression[selected] ?? "";
  const frets = useMemo(
    () => selectedChordShape(chord, shapes[chord])?.frets ?? [0, 0, 0, 0, 0, 0],
    [chord, shapes]
  );
  const fingering = useMemo(
    () =>
      fingeringChord
        ? selectedChordShape(fingeringChord, shapes[fingeringChord])
        : undefined,
    [fingeringChord, shapes]
  );
  const options = useMemo(
    () =>
      fingeringChord ? chordShapeOptions(fingeringChord, fingering?.index) : [],
    [fingeringChord, fingering?.index]
  );
  const shapePages = Math.max(1, Math.ceil(options.length / 4));
  const openFingerings = (name: string) => {
    if (!tabRecording) tablature.pause();
    const selectedShape = selectedChordShape(name, shapes[name]);
    const available = chordShapeOptions(name, selectedShape?.index);
    setShapePage(
      Math.max(
        0,
        Math.floor(
          available.findIndex(
            (option) => option.index === selectedShape?.index
          ) / 4
        )
      )
    );
    setFingeringChord(name);
  };
  const selectChord = (index: number) => {
    if (!tabRecording) tablature.pause();
    setSelected(index);
  };
  const removeChord = (removed: number) => {
    if (progression.length <= 1) return;
    const remaining = progression.filter((_, index) => index !== removed);
    const nextSelected =
      selected > removed
        ? selected - 1
        : Math.min(selected, remaining.length - 1);
    setProgression(remaining);
    setPattern((previous) => {
      if (!previous) return null;
      const markers = Object.fromEntries(
        Object.entries(previous)
          .filter(([, index]) => index !== removed)
          .map(([step, index]) => [step, index > removed ? index - 1 : index])
      );
      return { 0: nextSelected, ...markers };
    });
    setSelected(nextSelected);
    setPlaying(false);
  };
  const pitches = useMemo(
    () =>
      frets.map((fret, index) =>
        fret === null ? null : guitarMidi[index] + fret
      ),
    [frets]
  );
  const pitchKey = pitches.join(",");
  const currentPitches = useRef(pitches);
  const previousPitches = useRef(pitches);
  const prepared = useRef(new Set<string>());
  const pendingPlucks = useRef(
    new Map<number, { controller: AbortController; context: object }>()
  );
  const clock = useRef({
    origin: 0,
    step: -1,
    pulseOrigin: 0,
    metronome: false,
    running: false,
    wasPlaying: false,
    tempo: 0,
    beats: 4,
    linkedMetronome: false
  });
  currentPitches.current = pitches;
  const frame = useMemo(
    () => guitarLayout(layout.width, layout.height, zoom),
    [layout.width, layout.height, zoom]
  );
  const landscape = screenSize.width > screenSize.height;
  const active = focused && foreground;
  const finishGuitarTake = useCallback(
    async (showRecordings = true) => {
      const take = guitarTake.current;
      if (!take) return;
      guitarTake.current = null;
      savingGuitar.current = true;
      setGuitarRecording(false);
      setOpeningAudio(true);
      try {
        const wave = await take.render();
        if (!wave) return;
        const songId = await playRecordingsSong(t("PlayRecordingsTitle"));
        await saveGuitarTake(songId, wave);
        if (showRecordings) {
          setAudioSongId(songId);
          setAudioOpen(true);
        }
      } catch {
        if (showRecordings) Alert.alert(t("RecordingError"));
      } finally {
        savingGuitar.current = false;
        setOpeningAudio(false);
      }
    },
    [t]
  );
  useEffect(() => {
    if (!active) void finishGuitarTake(false);
  }, [active, finishGuitarTake]);
  useEffect(() => {
    if (!guitarRecording) return;
    const timeout = setTimeout(
      () => void finishGuitarTake(),
      GUITAR_TAKE_LIMIT_MS
    );
    return () => clearTimeout(timeout);
  }, [finishGuitarTake, guitarRecording]);
  const showTabNotes = useCallback(
    (notes: TabNote[]) => {
      setTabNotes([
        ...new Map(notes.map((entry) => [entry.string, entry])).values()
      ]);
      if (notes.length) {
        const counts = [...plucks.value];
        notes.forEach(({ string }) => {
          counts[string] = (counts[string] ?? 0) + 1;
        });
        plucks.value = counts;
      }
    },
    [plucks]
  );
  const tablature = useTablature(active, showTabNotes, false);
  const { capture: captureTabNotes, pause: pauseTabPlayback } = tablature;
  const tabRecording =
    tablature.status === "recording" ||
    (tablature.status === "countingIn" &&
      tablature.countIn?.target === "record");
  const tabPlayback =
    tablature.status === "preparing" ||
    tablature.status === "playing" ||
    (tablature.status === "countingIn" && !tabRecording);
  const tabOwnsAudio = tabPlayback || tabRecording;
  const stopBacking = useCallback(() => {
    setPlaying(false);
    setMetronome(false);
    clock.current.linkedMetronome = false;
  }, []);
  const tabSession = useTablatureSession(
    tablature,
    active,
    tempo,
    beats,
    stopBacking
  );
  const tabWindowOpen = tabToolsOpen || !!tabSession.dialog || practiceOpen;
  useEffect(() => {
    if (!focused) return;
    NativeModules.ScreenOrientation?.setPortrait(!tabWindowOpen);
    return () => NativeModules.ScreenOrientation?.setPortrait(false);
  }, [focused, tabWindowOpen]);
  const touchContext = useMemo(
    () => ({
      active,
      status: tablature.status,
      practiceOpen,
      audioInterruption,
      zoomAdjusting,
      frame
    }),
    [
      active,
      tablature.status,
      practiceOpen,
      audioInterruption,
      zoomAdjusting,
      frame
    ]
  );
  const liveTouchContext = useRef<typeof touchContext | null>(null);
  const strumTouchContext = useRef<typeof touchContext | null>(null);

  useLayoutEffect(() => {
    const previous = liveTouchContext.current;
    // Let an ongoing strum finish its own pause of tab playback. Any later
    // transport, navigation or interruption change revokes that handoff.
    if (
      strumTouchContext.current !== previous ||
      touchContext.status !== "idle" ||
      touchContext.active !== previous?.active ||
      touchContext.practiceOpen !== previous?.practiceOpen ||
      touchContext.audioInterruption !== previous?.audioInterruption ||
      touchContext.zoomAdjusting !== previous?.zoomAdjusting ||
      touchContext.frame !== previous?.frame
    )
      strumTouchContext.current = null;
    liveTouchContext.current = touchContext;
  }, [touchContext]);
  useLayoutEffect(
    () => () => {
      liveTouchContext.current = null;
      strumTouchContext.current = null;
    },
    []
  );

  useLayoutEffect(() => {
    const requests = pendingPlucks.current;
    return () => {
      requests.forEach((request) => request.controller.abort());
      requests.clear();
    };
  }, [active, pitchKey, practiceOpen, audioInterruption, frame, zoomAdjusting]);

  useLayoutEffect(() => {
    touches.value = {};
  }, [frame, zoomAdjusting, touches]);

  useEffect(() => {
    if (tabOwnsAudio) stopBacking();
  }, [tabOwnsAudio, stopBacking]);

  useEffect(() => {
    const listener = performanceAudio.listen((event) => {
      if (event.state !== "playbackInterrupted") return;
      liveTouchContext.current = null;
      strumTouchContext.current = null;
      setAudioInterruption((value) => value + 1);
      void finishGuitarTake(false);
      prepared.current.clear();
      pauseTabPlayback();
      stopBacking();
    });
    return () => listener.remove();
  }, [finishGuitarTake, pauseTabPlayback, stopBacking]);

  useEffect(() => {
    MicrophoneStream.setKeepAwake(practiceOpen && active, "tablature-practice");
    return () => MicrophoneStream.setKeepAwake(false, "tablature-practice");
  }, [active, practiceOpen]);

  useEffect(() => {
    const listener = AppState.addEventListener("change", (state) =>
      setForeground(state === "active")
    );
    return () => listener.remove();
  }, []);
  useEffect(() => {
    if (!active) {
      setZoomAdjusting(false);
      prepared.current.clear();
      setPlaying(false);
      setMetronome(false);
      clock.current.linkedMetronome = false;
      plucks.value = [];
      performanceAudio.stopPlayback();
    }
    return () => {
      performanceAudio.stopPlayback();
    };
  }, [active, plucks]);
  useEffect(() => {
    const transport = clock.current;
    const enabled = active && metronome && !tabOwnsAudio;
    const starting = playing && !transport.wasPlaying;
    const update =
      enabled !== transport.metronome ||
      tempo !== transport.tempo ||
      beats !== transport.beats ||
      (enabled && starting);
    transport.wasPlaying = playing;
    transport.tempo = tempo;
    transport.beats = beats;
    transport.metronome = enabled;
    if (!update) return;
    let phase = 0;
    if (enabled) {
      if (transport.running && !starting) {
        phase = ((Date.now() - transport.origin) / (60000 / tempo)) % beats;
      } else {
        transport.origin = Date.now();
        transport.step = -1;
      }
      transport.pulseOrigin = transport.origin;
    }
    performanceAudio.metronome(tempo, enabled, phase, beats);
  }, [active, metronome, tempo, beats, playing, tabOwnsAudio]);
  useEffect(() => {
    if (!active || tabPlayback) {
      prepared.current.clear();
      return;
    }
    const controller = new AbortController();
    const notes = currentPitches.current;
    notes.forEach((midi, index) => {
      if (previousPitches.current[index] !== midi) {
        prepared.current.delete(
          `440:${previousPitches.current[index]}:string${index}`
        );
        performanceAudio.stopGuitarString(index);
        guitarTake.current?.release(index);
      }
    });
    previousPitches.current = notes;
    void (async () => {
      for (let index = 0; index < notes.length; index++) {
        if (controller.signal.aborted) break;
        const midi = notes[index];
        if (
          midi !== null &&
          !prepared.current.has(`440:${midi}:string${index}`)
        ) {
          await warmGuitar([midi], 440, controller.signal, index);
          if (!controller.signal.aborted)
            prepared.current.add(`440:${midi}:string${index}`);
        }
      }
    })().catch(() => {
      // Prewarming is optional; a later touch can retry a failed sample.
    });
    return () => controller.abort();
  }, [active, pitchKey, tabPlayback]);
  useEffect(() => {
    if (!active || !playing || !progression.length || tabOwnsAudio) return;
    const duration = 60000 / tempo / 2;
    const slots = beats * 2;
    const now = Date.now();
    const transport = clock.current;
    transport.origin = transport.metronome
      ? now - ((now - transport.pulseOrigin) % (duration * 2))
      : now;
    transport.step = -1;
    transport.running = true;
    const advance = () => {
      const { origin, step } = transport;
      const next = Math.max(0, Math.floor((Date.now() - origin) / duration));
      if (next !== step) {
        if (pattern) {
          let target: number | undefined;
          for (
            let slot = Math.max(step + 1, next - slots + 1);
            slot <= next;
            slot++
          ) {
            const marker = pattern[slot % slots];
            if (marker !== undefined) target = marker;
          }
          if (target !== undefined) setSelected(target);
        } else if (step >= 0) {
          const cycles = Math.floor(next / slots) - Math.floor(step / slots);
          if (cycles)
            setSelected((index) => (index + cycles) % progression.length);
        }
        transport.step = next;
      }
    };
    advance();
    const timer = setInterval(advance, 30);
    return () => {
      transport.running = false;
      clearInterval(timer);
    };
  }, [
    active,
    playing,
    progression.length,
    tempo,
    beats,
    pattern,
    tabOwnsAudio
  ]);

  const playStrings = useCallback(
    (indices: number[]) => {
      // UI-thread touches can reach JS after navigation or a new recording.
      // Only the context that received the touch may play or capture it.
      if (
        (liveTouchContext.current !== touchContext &&
          strumTouchContext.current !== touchContext) ||
        !touchContext.active ||
        touchContext.practiceOpen ||
        touchContext.zoomAdjusting
      )
        return;
      if (tabPlayback) {
        strumTouchContext.current = touchContext;
        pauseTabPlayback();
      }
      captureTabNotes(
        indices.flatMap((index) => {
          const midi = currentPitches.current[index];
          return midi === null || midi === undefined
            ? []
            : [{ string: index, fret: midi - guitarMidi[index] }];
        })
      );
      indices.forEach((index) => {
        const midi = currentPitches.current[index];
        if (midi === null || midi === undefined) return;
        const key = `440:${midi}:string${index}`;
        const take = guitarTake.current;
        const wave = take && preparedGuitarWave(key);
        if (prepared.current.has(key) && (!take || wave)) {
          performanceAudio.guitarString(key, index);
          if (wave) take?.pluck(index, wave);
          return;
        }
        // First-touch synthesis must yield just like prewarming. Keep only one
        // pending attack per string instead of playing a delayed burst of taps.
        const pending = pendingPlucks.current.get(index);
        if (pending?.context === touchContext) return;
        pending?.controller.abort();
        const controller = new AbortController();
        pendingPlucks.current.set(index, {
          controller,
          context: touchContext
        });
        void warmGuitar([midi], 440, controller.signal, index)
          .then(() => {
            if (
              controller.signal.aborted ||
              currentPitches.current[index] !== midi ||
              (liveTouchContext.current !== touchContext &&
                strumTouchContext.current !== touchContext)
            )
              return;
            prepared.current.add(key);
            performanceAudio.guitarString(key, index);
            const wave = guitarTake.current && preparedGuitarWave(key);
            if (wave) guitarTake.current?.pluck(index, wave);
          })
          .catch(() => {})
          .finally(() => {
            if (pendingPlucks.current.get(index)?.controller === controller)
              pendingPlucks.current.delete(index);
          });
      });
    },
    [captureTabNotes, pauseTabPlayback, tabPlayback, touchContext]
  );
  const gesture = useMemo(
    () =>
      Gesture.Manual()
        .onTouchesDown((event, manager) => {
          if (!Object.keys(touches.value).length) {
            manager.begin();
            manager.activate();
          }
          const tracked = { ...touches.value };
          const hit: number[] = [];
          for (const touch of event.changedTouches) {
            const span = guitarStringSpan(frame, touch.y);
            const spacing = span.width / 5;
            const index = Math.round((touch.x - span.left) / spacing);
            tracked[touch.id] = { x: touch.x, first: index };
            if (
              active &&
              !zoomAdjusting &&
              touch.y >= Math.max(65, frame.stringTop + 65) &&
              touch.y <= frame.stringBottom &&
              index >= 0 &&
              index < 6 &&
              frets[index] !== null
            )
              hit.push(index);
          }
          touches.value = tracked;
          if (hit.length) {
            const counts = [...plucks.value];
            hit.forEach((index) => {
              counts[index] = (counts[index] ?? 0) + 1;
            });
            plucks.value = counts;
            runOnJS(playStrings)(hit);
          }
        })
        .onTouchesMove((event) => {
          const tracked = { ...touches.value };
          const hit: number[] = [];
          for (const touch of event.changedTouches) {
            const previous = tracked[touch.id];
            if (!previous) continue;
            const span = guitarStringSpan(frame, touch.y);
            const spacing = span.width / 5;
            const crossed: number[] = [];
            if (
              active &&
              !zoomAdjusting &&
              touch.y >= Math.max(65, frame.stringTop + 65) &&
              touch.y <= frame.stringBottom
            ) {
              for (let index = 0; index < 6; index++) {
                const x = span.left + spacing * index;
                if (
                  index !== previous.first &&
                  frets[index] !== null &&
                  (touch.x > previous.x
                    ? x > previous.x && x <= touch.x
                    : x < previous.x && x >= touch.x)
                )
                  crossed.push(index);
              }
            }
            if (touch.x < previous.x) crossed.reverse();
            hit.push(...crossed);
            tracked[touch.id] = {
              x: touch.x,
              first:
                Math.abs(touch.x - span.left - previous.first * spacing) >
                spacing / 2
                  ? -1
                  : previous.first
            };
          }
          touches.value = tracked;
          if (hit.length) {
            const counts = [...plucks.value];
            hit.forEach((index) => {
              counts[index] = (counts[index] ?? 0) + 1;
            });
            plucks.value = counts;
            runOnJS(playStrings)(hit);
          }
        })
        .onTouchesUp((event, manager) => {
          const tracked = { ...touches.value };
          event.changedTouches.forEach((touch) => {
            delete tracked[touch.id];
          });
          touches.value = tracked;
          if (!Object.keys(tracked).length) manager.end();
        })
        .onTouchesCancelled((_event, manager) => manager.end())
        .onFinalize(() => {
          touches.value = {};
        }),
    [active, zoomAdjusting, frame, frets, playStrings, plucks, touches]
  );
  const chordChoices =
    picker || patternStep !== null ? (
      <View style={styles.chordChoices}>
        <View style={styles.grid}>
          {chordFamilies.map((family) => (
            <Action
              key={family}
              glass
              label={family || "C · Cm"}
              selected={chordFamily === family}
              onPress={() => setChordFamily(family)}
            />
          ))}
        </View>
        <View style={styles.grid}>
          {(chordFamily
            ? chordRoots.map((root) => root + chordFamily)
            : Object.keys(recordedChordFrets)
          ).map((name) => (
            <Action
              key={name}
              glass
              label={name}
              onPress={() => {
                if (!tabRecording) tablature.pause();
                if (patternStep === null) {
                  setProgression((list) => [...list, name]);
                  setSelected(progression.length);
                } else {
                  let index = progression.indexOf(name);
                  if (index < 0) {
                    index = progression.length;
                    setProgression((list) => [...list, name]);
                  }
                  const target = index;
                  setPattern((previous) => ({
                    0: selected,
                    ...previous,
                    [patternStep]: target
                  }));
                }
                setPlaying(false);
                setPicker(false);
                setPatternStep(null);
              }}
            />
          ))}
        </View>
      </View>
    ) : null;
  const strings = useMemo(
    () =>
      guitar.stringNotes!.map((string, index) => {
        const cue = tabPlayback
          ? tabNotes.find((entry) => entry.string === index)
          : undefined;
        const midi = cue ? guitarMidi[index] + cue.fret : pitches[index];
        return {
          ...string,
          name: midi === null ? "×" : noteNames[midi % 12],
          octave: midi === null ? 0 : Math.floor(midi / 12) - 1
        };
      }),
    [tabPlayback, tabNotes, pitches]
  );

  const chordControl = !tabPlayback && (
    <View
      style={styles.chordBadge}
      onLayout={({ nativeEvent }) =>
        setChordControlWidth(nativeEvent.layout.width)
      }
    >
      {[-1, 1].map((direction) => (
        <React.Fragment key={direction}>
          {direction === 1 && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("Fingering")}
              onPress={() => openFingerings(chord)}
              style={styles.currentChord}
            >
              <Text
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.35}
                style={[
                  styles.currentChordName,
                  { width: chordLayout.nameWidth }
                ]}
              >
                {chord}
              </Text>
              <Diagram
                frets={frets}
                width={chordLayout.diagramWidth}
                selected
              />
            </Pressable>
          )}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t(
              direction < 0 ? "PlayPreviousChord" : "PlayNextChord"
            )}
            disabled={progression.length < 2}
            onPress={() =>
              selectChord(
                (selected + direction + progression.length) % progression.length
              )
            }
            style={[styles.chordArrow, { width: chordLayout.arrowWidth }]}
          >
            <MaterialCommunityIcons
              name={direction < 0 ? "chevron-left" : "chevron-right"}
              size={22}
              color={palette.finish.highlight}
            />
          </Pressable>
        </React.Fragment>
      ))}
    </View>
  );

  const zoomControl = (
    <GuitarZoom
      vertical
      compact={controlsLayout.compact}
      value={frame.zoom}
      maximum={frame.maximumZoom}
      onChange={setZoom}
      onCommit={commitZoom}
      onInteractionChange={setZoomAdjusting}
    />
  );
  const recordButton = (
    recording: boolean,
    disabled: boolean,
    onPress: () => void,
    time?: string
  ) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t(recording ? "StopRecording" : "PlayRecord")}
      accessibilityHint={time}
      accessibilityState={{ selected: recording, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[styles.dockIcon, recording && styles.recordingControl]}
    >
      <MaterialCommunityIcons
        name={recording ? "stop-circle-outline" : "record-circle-outline"}
        size={24}
        color={recording ? palette.recorder.coreEdge : palette.finish.highlight}
      />
      {recording && time && <Text style={styles.recordTime}>{time}</Text>}
    </Pressable>
  );

  const recordingControl = recordButton(
    guitarRecording || tabRecording,
    !active || openingAudio,
    () => {
      if (guitarTake.current) void finishGuitarTake();
      else if (tablature.status === "recording") tablature.stopRecording();
      else if (tabRecording) tablature.pause();
      else setRecordMenu(true);
    }
  );

  return (
    <View style={styles.root}>
      {["readError", "writeError"].includes(tabSession.draftStatus) && (
        <View style={styles.draftStatus}>
          <Text accessibilityLiveRegion="polite" style={styles.draftMessage}>
            {t(
              tabSession.draftStatus === "readError"
                ? "TabDraftReadFailed"
                : "TabDraftWriteFailed"
            )}
          </Text>
          <Action
            glass
            compact
            label={t("TabDraftRetry")}
            onPress={tabSession.retryDraft}
          />
          {tabSession.draftStatus === "readError" && (
            <Action
              glass
              compact
              label={t("TabDraftStartNew")}
              onPress={tabSession.resetDraft}
            />
          )}
        </View>
      )}
      {tablature.error && !tabToolsOpen && (
        <Text accessibilityLiveRegion="polite" style={styles.draftMessage}>
          {t(tablature.error)}
        </Text>
      )}
      <GuitarSurface
        testID="play-guitar-stage"
        artwork={frame.artwork}
        topInset={insets.top}
        onLayout={({ nativeEvent }) => setLayout(nativeEvent.layout)}
      >
        {layout.width > 0 && (
          <>
            <GestureDetector gesture={gesture}>
              <Canvas style={StyleSheet.absoluteFill} accessible={false}>
                <Strings
                  rms={rms}
                  plucks={plucks}
                  note={note}
                  fill={fill}
                  fillKey={fillKey}
                  stringNotes={strings}
                  currString={
                    tabNotes.length
                      ? strings[tabNotes[tabNotes.length - 1].string]
                      : null
                  }
                  width={layout.width}
                  height={layout.height}
                  showNoteLabels={false}
                  zoom={zoom}
                />
              </Canvas>
            </GestureDetector>
            <View pointerEvents="none" style={StyleSheet.absoluteFill}>
              {tabNotes.map((entry) => (
                <View
                  key={entry.string}
                  testID={`play-tab-fret-${entry.string}`}
                  style={[
                    styles.tabFret,
                    {
                      top: controlsLayout.tabsTop + insets.top,
                      left:
                        guitarStringSpan(
                          frame,
                          controlsLayout.tabsTop + insets.top + 16
                        ).left +
                        (guitarStringSpan(
                          frame,
                          controlsLayout.tabsTop + insets.top + 16
                        ).width /
                          5) *
                          entry.string -
                        16
                    }
                  ]}
                >
                  <Text style={styles.tabFretText}>{entry.fret}</Text>
                </View>
              ))}
            </View>
          </>
        )}
        <View
          style={[
            styles.sideTabs,
            { top: controlsLayout.tabsTop + insets.top }
          ]}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t(
              tabRecording ? "TabStopRecording" : "TabTitle"
            )}
            disabled={!tabSession.draftReady || guitarRecording}
            onPress={() => {
              if (tablature.status === "recording") tablature.stopRecording();
              else if (tabRecording) tablature.pause();
              else setTabToolsOpen(true);
            }}
            style={[styles.topControl, tabRecording && styles.topControlActive]}
          >
            <MaterialCommunityIcons
              name={
                tabRecording ? "stop-circle-outline" : "playlist-music-outline"
              }
              size={24}
              color={palette.glass.accent}
            />
            <Text
              numberOfLines={1}
              adjustsFontSizeToFit
              style={styles.topLabel}
            >
              {t(tabRecording ? "TabStopRecording" : "PlayTabs")}
            </Text>
            {tabSession.dirty && <View style={styles.unsavedDot} />}
          </Pressable>
        </View>
        <View
          style={[
            styles.zoomTools,
            { top: controlsLayout.tabsTop + insets.top }
          ]}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("GuitarZoom")}
            accessibilityState={{ expanded: zoomOpen }}
            onPress={() => setZoomOpen((value) => !value)}
            style={[styles.topControl, styles.zoomToggle]}
          >
            <MaterialCommunityIcons
              name={zoomOpen ? "close" : "magnify-plus-outline"}
              size={24}
              color={palette.playPanel.highlight}
            />
            <Text style={styles.topLabel}>{Math.round(frame.zoom * 100)}%</Text>
          </Pressable>
          {zoomOpen && (
            <View
              style={[
                styles.zoomRail,
                {
                  height: controlsLayout.height,
                  top: controlsLayout.top
                }
              ]}
            >
              {zoomControl}
            </View>
          )}
        </View>
        <View
          style={[
            styles.playDock,
            { top: controlsLayout.dockTop + insets.top }
          ]}
          onLayout={({ nativeEvent }) =>
            setDockHeight(nativeEvent.layout.height)
          }
        >
          <LinearGradient
            pointerEvents="none"
            colors={[
              palette.playPanel.glassTop,
              palette.playPanel.glassMiddle,
              palette.playPanel.glassBottom
            ]}
            style={styles.railFinish}
          />
          <View style={styles.chordRail}>
            <ScrollView
              ref={chordScroll}
              horizontal
              scrollEnabled={!draggingChord}
              scrollEventThrottle={16}
              onLayout={({ nativeEvent }) => {
                chordViewport.current.width = nativeEvent.layout.width;
              }}
              onContentSizeChange={(width) => {
                chordViewport.current.content = width;
              }}
              onScroll={({ nativeEvent }) => {
                chordViewport.current.offset = nativeEvent.contentOffset.x;
              }}
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.chords}
            >
              {progression.map((name, index) => (
                <ReorderableChord
                  key={index}
                  index={index}
                  scrollDelta={chordScrollDelta}
                  onStart={beginChordDrag}
                  onMove={updateChordDrag}
                  onDrop={dropChord}
                  onFinish={finishChordDrag}
                  onLayout={({ nativeEvent }) => {
                    chordFrames.current[index] = nativeEvent.layout;
                  }}
                  style={[styles.chip, selected === index && styles.selected]}
                >
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={name}
                    accessibilityState={{ selected: selected === index }}
                    accessibilityHint={t("ChordReorderHint")}
                    accessibilityActions={[
                      ...(index > 0
                        ? [{ name: "moveLeft", label: t("ChordMoveLeft") }]
                        : []),
                      ...(index < progression.length - 1
                        ? [{ name: "moveRight", label: t("ChordMoveRight") }]
                        : [])
                    ]}
                    onAccessibilityAction={({ nativeEvent }) => {
                      if (nativeEvent.actionName === "moveLeft")
                        moveChord(index, index - 1);
                      if (nativeEvent.actionName === "moveRight")
                        moveChord(index, index + 1);
                    }}
                    onPress={() => {
                      if (!chordDrag.current) selectChord(index);
                    }}
                    style={styles.chipSelect}
                  >
                    <Text
                      style={[
                        styles.chipText,
                        selected === index && styles.selectedInk
                      ]}
                    >
                      {name}
                    </Text>
                  </Pressable>
                  {progression.length > 1 && (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`${t("Delete")} ${name}`}
                      disabled={draggingChord}
                      onPress={() => removeChord(index)}
                      style={styles.chipRemove}
                    >
                      <MaterialCommunityIcons
                        name="close"
                        size={12}
                        color={
                          selected === index
                            ? palette.gold.ink
                            : palette.finish.highlight
                        }
                      />
                    </Pressable>
                  )}
                </ReorderableChord>
              ))}
            </ScrollView>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("AddChord")}
              disabled={draggingChord || progression.length >= 24}
              onPress={() => {
                setPatternStep(null);
                setPicker(true);
              }}
              style={styles.dockIcon}
            >
              <MaterialCommunityIcons
                name="plus"
                size={24}
                color={palette.finish.highlight}
              />
            </Pressable>
          </View>
          <View style={styles.transportRail}>
            <View style={styles.transportColumn}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t(playing ? "Pause" : "AutoChords")}
                accessibilityState={{
                  selected: playing,
                  disabled: !progression.length || tabRecording
                }}
                disabled={!progression.length || tabRecording}
                onPress={() => {
                  if (!tabRecording) tablature.pause();
                  if (playing) {
                    clock.current.linkedMetronome = metronome;
                    setMetronome(false);
                  } else setMetronome(clock.current.linkedMetronome);
                  setPlaying(!playing);
                }}
                style={[styles.playButton, playing && styles.selected]}
              >
                <MaterialCommunityIcons
                  name={playing ? "pause" : "play"}
                  size={26}
                  color={palette.gold.ink}
                />
              </Pressable>
              {recordingControl}
            </View>
            {chordControl}
            <View style={styles.transportActions}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("Metronome")}
                accessibilityState={{
                  selected: metronome,
                  disabled: tabOwnsAudio
                }}
                disabled={tabOwnsAudio}
                onPress={() => {
                  clock.current.linkedMetronome = !metronome;
                  setMetronome(!metronome);
                }}
                style={[styles.dockIcon, metronome && styles.selected]}
              >
                <MaterialCommunityIcons
                  name="metronome"
                  size={24}
                  color={
                    metronome ? palette.gold.ink : palette.finish.highlight
                  }
                />
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`${tempo} BPM, ${t("PlayPattern")}`}
                onPress={() => {
                  if (!tabRecording) tablature.pause();
                  setPlaying(false);
                  setTempoInput(String(tempo));
                  setSettings(true);
                }}
                style={styles.dockIcon}
              >
                <MaterialCommunityIcons
                  name="dots-horizontal"
                  size={28}
                  color={palette.finish.highlight}
                />
              </Pressable>
            </View>
          </View>
        </View>
        {tabToolsOpen && (
          <TablaturePanel
            standalone
            visible={!tabSession.dialog}
            onClose={() => setTabToolsOpen(false)}
            transport={tablature}
            title={tabSession.song?.title}
            dirty={tabSession.dirty}
            expanded={false}
            onToggle={tabSession.toggle}
            disabled={!tabSession.draftReady}
            onOpen={tabSession.open}
            onSave={tabSession.save}
            onRecord={() => {
              setTabToolsOpen(false);
              tabSession.record();
            }}
            onPractice={() => {
              if (!tabSession.draftReady || tabRecording) return;
              setTabToolsOpen(false);
              stopBacking();
              setPracticeOpen(true);
            }}
          />
        )}
        {audioSongId && (
          <SongRecorder
            songId={audioSongId}
            active={active}
            browseOnly
            open={audioOpen}
            onOpened={() => setAudioOpen(false)}
            onStart={stopBacking}
          />
        )}
        {recordMenu && (
          <Sheet title={t("PlayRecord")} onClose={() => setRecordMenu(false)}>
            <Text style={styles.recordHint}>{t("PlayRecordAudioHint")}</Text>
            <Action
              glass
              showLabel
              icon="guitar-acoustic"
              label={t("PlayRecordAudio")}
              disabled={openingAudio || tabOwnsAudio}
              onPress={() => {
                if (guitarTake.current || savingGuitar.current) return;
                setRecordMenu(false);
                guitarTake.current = new GuitarTake();
                setGuitarRecording(true);
              }}
            />
            <Action
              glass
              showLabel
              icon="folder-music-outline"
              label={t("MyRecordings")}
              disabled={openingAudio}
              onPress={() => {
                setRecordMenu(false);
                setOpeningAudio(true);
                void playRecordingsSong(t("PlayRecordingsTitle"))
                  .then((id) => {
                    setAudioSongId(id);
                    setAudioOpen(true);
                  })
                  .catch(() => Alert.alert(t("RecordingError")))
                  .finally(() => setOpeningAudio(false));
              }}
            />
            <Text style={styles.recordHint}>{t("PlayRecordTabsHint")}</Text>
            <Action
              glass
              showLabel
              icon="playlist-music-outline"
              label={t("PlayRecordTabs")}
              disabled={!tabSession.draftReady}
              onPress={() => {
                setRecordMenu(false);
                setTabToolsOpen(false);
                tabSession.record();
              }}
            />
          </Sheet>
        )}
        {picker && (
          <Sheet title={t("AddChord")} onClose={() => setPicker(false)}>
            {chordChoices}
          </Sheet>
        )}
        {fingeringChord && (
          <Sheet
            title={`${fingeringChord} · ${t("Fingering")}`}
            onClose={() => setFingeringChord(null)}
          >
            <View style={styles.grid}>
              {options.slice(shapePage * 4, shapePage * 4 + 4).map((option) => (
                <Pressable
                  key={option.index}
                  accessibilityRole="button"
                  accessibilityLabel={`${t("Fingering")} ${option.index + 1}: ${option.frets.map((fret) => fret ?? "×").join(", ")}`}
                  accessibilityState={{
                    selected: fingering?.index === option.index
                  }}
                  style={[
                    styles.shape,
                    landscape && styles.landscapeShape,
                    fingering?.index === option.index && styles.shapeSelected
                  ]}
                  onPress={() => {
                    setShapes((previous) => ({
                      ...previous,
                      [fingeringChord]: option.index
                    }));
                    setFingeringChord(null);
                  }}
                >
                  <Text style={styles.position}>
                    {option.position === 0
                      ? t("OpenPosition")
                      : t("PositionFret", { fret: option.position })}
                  </Text>
                  <Diagram
                    frets={option.frets}
                    width={104}
                    selected={fingering?.index === option.index}
                  />
                  <Text style={styles.label}>
                    {option.label}
                    {fingering?.index === option.index ? " ✓" : ""}
                  </Text>
                </Pressable>
              ))}
            </View>
            {shapePages > 1 && (
              <View style={styles.controls}>
                <Action
                  glass
                  icon="chevron-left"
                  label={t("PreviousShapes")}
                  disabled={shapePage === 0}
                  onPress={() => setShapePage(shapePage - 1)}
                />
                <Text style={styles.label}>
                  {shapePage + 1} / {shapePages}
                </Text>
                <Action
                  glass
                  icon="chevron-right"
                  label={t("NextShapes")}
                  disabled={shapePage + 1 >= shapePages}
                  onPress={() => setShapePage(shapePage + 1)}
                />
              </View>
            )}
          </Sheet>
        )}
        {settings && (
          <Sheet
            title={t(patternStep === null ? "PlayPattern" : "ChangeChord")}
            onClose={() => {
              setSettings(false);
              setPatternStep(null);
            }}
          >
            {patternStep !== null ? (
              <>
                <Action
                  glass
                  icon="chevron-left"
                  label={t("Back")}
                  onPress={() => setPatternStep(null)}
                />
                {patternStep > 0 && (
                  <Action
                    glass
                    label={t("ContinueChord")}
                    onPress={() => {
                      setPattern((previous) => {
                        const next: Record<number, number> = {
                          0: selected,
                          ...previous
                        };
                        delete next[patternStep];
                        return next;
                      });
                      setPatternStep(null);
                    }}
                  />
                )}
                {chordChoices}
              </>
            ) : (
              <>
                <View style={styles.controls}>
                  <Text style={styles.label}>{t("Metronome")}</Text>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t("Metronome")}
                    accessibilityState={{
                      selected: metronome,
                      disabled: tabOwnsAudio
                    }}
                    disabled={tabOwnsAudio}
                    onPress={() => {
                      clock.current.linkedMetronome = !metronome;
                      setMetronome(!metronome);
                    }}
                    style={[styles.dockIcon, metronome && styles.selected]}
                  >
                    <MaterialCommunityIcons
                      name="metronome"
                      size={24}
                      color={
                        metronome ? palette.gold.ink : palette.finish.highlight
                      }
                    />
                  </Pressable>
                </View>
                <Text style={styles.label}>{t("Tempo")}</Text>

                <View style={styles.controls}>
                  <Action
                    glass
                    label="−"
                    disabled={tempo <= 40}
                    onPress={() => {
                      const value = Math.max(40, tempo - 5);
                      setTempo(value);
                      setTempoInput(String(value));
                    }}
                  />
                  <TextInput
                    accessibilityLabel={t("Tempo")}
                    style={styles.tempoInput}
                    keyboardType="number-pad"
                    selectTextOnFocus
                    maxLength={3}
                    value={tempoInput}
                    onChangeText={(value) => {
                      const digits = value.replace(/\D/g, "");
                      setTempoInput(digits);
                      const bpm = Number(digits);
                      if (bpm >= 40 && bpm <= 200) setTempo(bpm);
                    }}
                    onEndEditing={() => setTempoInput(String(tempo))}
                  />
                  <Action
                    glass
                    label="+"
                    disabled={tempo >= 200}
                    onPress={() => {
                      const value = Math.min(200, tempo + 5);
                      setTempo(value);
                      setTempoInput(String(value));
                    }}
                  />
                </View>
                <Text style={styles.label}>{t("PatternBeats")}</Text>
                <View style={styles.controls}>
                  {[1, 2, 3, 4, 8].map((value) => (
                    <Action
                      key={value}
                      glass
                      label={String(value)}
                      selected={beats === value}
                      onPress={() => setBeats(value)}
                    />
                  ))}
                </View>
                <Text style={styles.hint}>{t("PatternChangeHint")}</Text>
                <View style={styles.grid}>
                  {Array.from({ length: beats * 2 }, (_, slot) => {
                    const marker =
                      pattern?.[slot] ?? (slot === 0 ? selected : undefined);
                    const label =
                      marker === undefined ? "·" : (progression[marker] ?? "+");
                    return (
                      <Pressable
                        key={slot}
                        accessibilityRole="button"
                        accessibilityLabel={`${Math.floor(slot / 2) + 1}${slot % 2 ? ` ${t("BeatAnd")}` : ""}: ${marker === undefined ? t("ContinueChord") : label}`}
                        style={[
                          styles.patternSlot,
                          marker !== undefined && styles.shapeSelected
                        ]}
                        onPress={() => {
                          setPlaying(false);
                          setPatternStep(slot);
                        }}
                      >
                        <Text style={styles.position}>
                          {slot % 2 ? t("BeatAnd") : String(slot / 2 + 1)}
                        </Text>
                        <Text style={styles.slotChord}>{label}</Text>
                      </Pressable>
                    );
                  })}
                </View>
                {pattern && (
                  <Action
                    glass
                    label={t("ClearPatternChanges")}
                    onPress={() => setPattern(null)}
                  />
                )}
              </>
            )}
          </Sheet>
        )}
      </GuitarSurface>
      {tabSession.dialog && (
        <TablatureLibrary
          mode={tabSession.dialog}
          tab={tablature.tab}
          practice={tablature.practice}
          song={tabSession.song}
          onLoad={tabSession.choose}
          onSaved={tabSession.saved}
          onNew={tabSession.create}
          onClose={tabSession.close}
        />
      )}
      {practiceOpen && (
        <TablaturePractice
          transport={tablature}
          title={tabSession.song?.title}
          active={active}
          disabled={!tabSession.draftReady}
          onClose={() => {
            tablature.pause();
            setPracticeOpen(false);
          }}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  recordTime: {
    fontSize: 9,
    lineHeight: 11,
    color: palette.recorder.coreEdge,
    fontVariant: ["tabular-nums"]
  },
  recordingControl: {
    borderWidth: 1,
    borderColor: palette.recorder.coreEdge,
    backgroundColor: palette.glass.control
  },
  recordHint: {
    color: palette.glass.muted,
    fontSize: 14,
    lineHeight: 21,
    marginVertical: 10
  },
  root: { flex: 1, backgroundColor: palette.paper.background },
  sideTabs: { position: "absolute", left: 0, width: 54 },
  zoomTools: {
    position: "absolute",
    right: 0,
    width: 54,
    alignItems: "center",
    gap: 8,
    zIndex: 2
  },
  zoomRail: { position: "absolute", right: 3, width: 48 },
  zoomToggle: {
    width: 54,
    borderTopRightRadius: 0,
    borderBottomRightRadius: 0,
    borderTopLeftRadius: 18,
    borderBottomLeftRadius: 18
  },
  topControl: {
    minHeight: 72,
    paddingVertical: 10,
    paddingHorizontal: 4,
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    borderTopRightRadius: 18,
    borderBottomRightRadius: 18,
    borderWidth: 1,
    borderColor: palette.playPanel.edge,
    backgroundColor: palette.playPanel.surface,
    shadowColor: palette.gold.glow,
    shadowOpacity: 0.15,
    shadowRadius: 3,
    shadowOffset: { width: 0, height: 0 },
    elevation: 5
  },
  topControlActive: { backgroundColor: palette.glass.cell },
  topLabel: {
    color: palette.finish.highlight,
    fontSize: 13,
    fontWeight: "600",
    flexShrink: 1
  },
  unsavedDot: {
    width: 5,
    height: 5,
    borderRadius: 3,
    backgroundColor: palette.glass.accent
  },
  draftStatus: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 6
  },
  draftMessage: { flexShrink: 1, fontSize: 12, color: palette.glass.muted },
  tabFret: {
    position: "absolute",
    top: 72,
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: palette.glass.accent,
    alignItems: "center",
    justifyContent: "center"
  },
  tabFretText: { color: palette.gold.ink, fontSize: 16, fontWeight: "700" },
  chordBadge: {
    flex: 1,
    minWidth: 0,
    minHeight: 88,
    flexDirection: "row",
    alignItems: "center",
    overflow: "hidden"
  },
  currentChord: {
    flex: 1,
    minWidth: 0,
    minHeight: 64,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingHorizontal: 0
  },
  currentChordName: {
    color: palette.finish.highlight,
    fontSize: 32,
    fontFamily: Platform.OS === "ios" ? "Georgia" : "serif",
    flexShrink: 1
  },
  chordArrow: {
    width: 24,
    minHeight: 64,
    alignItems: "center",
    justifyContent: "center"
  },
  playDock: {
    position: "absolute",
    left: 8,
    right: 8,
    gap: 10,
    padding: 10,
    borderRadius: 24,
    borderWidth: 1,
    borderColor: palette.playPanel.edge,
    backgroundColor: palette.colors.transparent,
    shadowColor: palette.colors.black,
    shadowOpacity: 0.35,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
    elevation: 6
  },
  railFinish: { ...StyleSheet.absoluteFillObject, borderRadius: 23 },
  chordRail: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    overflow: "hidden"
  },
  chords: { gap: 6, alignItems: "center", flexGrow: 1 },
  chip: {
    flex: 1,
    minWidth: 64,
    height: 44,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: palette.playPanel.divider,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: palette.colors.blackOpacity
  },
  chipSelect: {
    alignSelf: "stretch",
    flex: 1,
    paddingLeft: 10,
    paddingRight: 24,
    alignItems: "center",
    justifyContent: "center"
  },
  chipRemove: {
    position: "absolute",
    top: 0,
    right: 0,
    width: 28,
    height: 28,
    alignItems: "center",
    justifyContent: "center"
  },
  selected: {
    backgroundColor: palette.playPanel.accent,
    borderColor: palette.playPanel.highlight
  },
  selectedInk: { color: palette.gold.ink },
  chipText: {
    color: palette.finish.highlight,
    fontSize: 22,
    fontFamily: Platform.OS === "ios" ? "Georgia" : "serif"
  },
  transportRail: {
    minHeight: 92,
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderColor: palette.playPanel.divider,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 6,
    overflow: "hidden"
  },
  transportColumn: { gap: 6, alignItems: "center", flexShrink: 0 },
  transportActions: { gap: 6, alignItems: "center", flexShrink: 0 },
  dockIcon: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderWidth: 1,
    borderColor: palette.playPanel.divider,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: palette.colors.blackOpacity
  },
  playButton: {
    width: 44,
    height: 44,
    flexShrink: 0,
    borderRadius: 22,
    borderWidth: 1,
    borderColor: palette.playPanel.highlight,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: palette.playPanel.accent,
    shadowColor: palette.gold.glow,
    shadowOpacity: 0.15,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 0 },
    elevation: 3
  },
  tempoInput: {
    width: 100,
    color: palette.glass.ink,
    fontSize: 22,
    textAlign: "center",
    borderWidth: 1,
    borderColor: palette.glass.edge,
    borderRadius: 12,
    padding: 10
  },
  controls: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    marginVertical: 4
  },
  shape: {
    width: "47%",
    alignItems: "center",
    paddingVertical: 10,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: palette.glass.edge,
    backgroundColor: palette.glass.surface
  },
  landscapeShape: { width: "23%" },
  shapeSelected: {
    borderColor: palette.glass.accent,
    backgroundColor: palette.glass.activeCard
  },
  patternSlot: {
    width: "22%",
    flexGrow: 1,
    minHeight: 64,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: palette.glass.edge,
    backgroundColor: palette.glass.surface,
    alignItems: "center",
    justifyContent: "center",
    padding: 6
  },
  slotChord: { color: palette.glass.ink, fontSize: 19, fontWeight: "600" },
  hint: { color: palette.glass.muted, fontSize: 13, marginVertical: 10 },
  position: { color: palette.glass.ink, fontSize: 13, marginBottom: 8 },
  label: { color: palette.glass.ink, fontSize: 16 },
  chordChoices: { gap: 18 },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 10 }
});
