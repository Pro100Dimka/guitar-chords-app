import {
  barAt,
  barStart,
  beatAt,
  performedTick,
  musicalTick
} from "../../components/score-grid";
import {
  audibleParts,
  defaultTrackVolumes,
  isBassScoreSlot,
  isDrumScoreSlot,
  physicalScoreString,
  scorePartIndex,
  replaceTablatureTrack,
  scorePlaybackTab,
  tablatureHasEvents,
  tablatureTrack
} from "../../components/tablature-tracks";
import { drumLane, drumScoreKey } from "../../components/tablature-drums";
import { bassNoteKey, prepareBassNote } from "../../components/bass-audio";
import { prepareScoreDrum } from "../../components/yamaha-groove";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { AppState } from "react-native";
import {
  guitarNoteKey,
  tabNoteExpression,
  warmGuitar
} from "../../components/guitar-audio";
import {
  performanceAudio,
  type ScheduledScoreNote
} from "../../components/performance-audio";
import {
  playMetronomePulse,
  prepareMetronomeSounds,
  stopMetronomeSounds,
  type MetronomeVoice
} from "../../components/metronome-audio";
import { usePreferences } from "../../components/preferences";
import {
  metronomeDivision,
  type MetronomeSettings
} from "../../components/metronome-settings";
import {
  emptyTablature,
  editorTablatureSnapshot,
  normalizeTablature,
  sameTablature,
  tabBarTicks,
  tabNoteDuration,
  tabPlaybackEnd,
  tabEventOffset,
  tabNoteLanes,
  tabNotesByString,
  tabRingingHead,
  continuesTie,
  tabTickEnd,
  roundTabTick,
  tablatureLength,
  TAB_MAX_BARS,
  TAB_MAX_NOTES,
  TAB_TICKS_PER_BEAT,
  TAB_TUNING,
  TAB_METRONOME_SLOT,
  TabNote,
  Tablature
} from "../../components/tablature";
import {
  defaultTabPractice,
  normalizeTabPractice,
  TabPracticeSettings
} from "../../components/tablature-practice";

export type TabRange = { start: number; end: number };
type Status = "idle" | "preparing" | "countingIn" | "playing" | "recording";
type CountIn = {
  bar: number;
  beat: number;
  bars: number;
  target: "play" | "record";
};
interface Snapshot {
  tab: Tablature;
  status: Status;
  tick: number;
  error: string | null;
  speed: number;
  loop: boolean;
  range: TabRange | null;
  canUndo: boolean;
  canRedo: boolean;
  practice: TabPracticeSettings;
  practiceBpm: number;
  completedLoops: number;
  countIn: CountIn | null;
}
const runtime = globalThis as typeof globalThis & {
  performance: { now: () => number };
  __freeTuneScoreSessionId?: number;
};
const now = () => runtime.performance.now();
// Both native caches default to 32 keys. Keep four free for preview and clicks.
const SCORE_CACHE_KEYS = 28;
const WINDOW_KEYS = 12;
const STARTUP_LOOKAHEAD_MS = 120;
const CURSOR_INTERVAL_MS = 25;
// Leave a margin below the native deadline. Older binaries running Metro
// silently discard attacks and releases beyond their 250 ms limits.
const scoreLookahead = () => (performanceAudio.extendedScoreQueue ? 4000 : 240);
const openingLookahead = () =>
  performanceAudio.scoreSchedulingSupported
    ? scoreLookahead()
    : STARTUP_LOOKAHEAD_MS;
const PRELOAD_LOOKAHEAD_MS = 1000;
const MAX_SCORE_KEYS = 128;
// Repeated notes share samples. Both extended schedulers accept 256 notes
// per batch, with two native events per note (attack and release).
const MAX_QUEUED_NOTES = 256;
const HISTORY_LIMIT = 50;
const MAX_LATENESS_MS = 100;
const atOrAfter = (indices: number[], position: number) => {
  let low = 0;
  let high = indices.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (indices[middle] < position) low = middle + 1;
    else high = middle;
  }
  return low;
};
type ScoreVoice = { session: number; atMs: number };
type QueuedNotes = Map<TabNote, { end: number; voice: ScoreVoice }>;
type NoteGate = {
  voice?: ScoreVoice;
  timer: ReturnType<typeof setTimeout>;
  note: TabNote;
  end: number;
};
type ScoreClock = { time: number; performed: number; rate: number };
type CursorMotion = { until: number; tickAt: (time: number) => number };
type CountInClock = {
  time: number;
  beatMs: number;
  beatsPerBar: number;
  position: number;
  bars: number;
  target: "play" | "record";
  lastBeat: number;
  lastClick: number;
  unsubscribe: () => void;
};

export class TablatureTransport {
  private state: Snapshot = {
    tab: emptyTablature(),
    status: "idle",
    tick: 0,
    error: null,
    speed: 1,
    loop: false,
    range: null,
    canUndo: false,
    canRedo: false,
    practice: defaultTabPractice(),
    practiceBpm: 80,
    completedLoops: 0,
    countIn: null
  };
  // Control consumers do not need to rebuild the guitar for every clock tick.
  private controls = this.state;
  private listeners = new Set<() => void>();
  private boundedTab: Tablature | undefined;
  private tabEnd = 0;
  private playbackSource: Tablature | undefined;
  private playbackDocument: Tablature | undefined;
  private playbackTranspose = 0;
  private indexedTab: Tablature | undefined;
  private indexedBpm = 0;
  private indexedFrom = 0;
  private indexedUntil = 0;
  private fermataTab: Tablature | undefined;
  private fermatas: Array<{ tick: number; release: number }> = [];
  private notesByKey = new Map<string, number[]>();
  private preparedWindow:
    | {
        volumes?: number[];
        cursor: number;
        complete: boolean;
        start: number;
        end: number;
        loop: boolean;
        bpm: number;
      }
    | undefined;
  private active = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private advanceAt = 0;
  private controller: AbortController | undefined;
  private pressController: AbortController | undefined;
  private preparationFrame?: number;
  private generation = 0;
  private position = 0;
  private clock = { time: 0, tick: 0, performed: 0 };
  private recordStart: number | undefined;
  private cursor = 0;
  private consumedTick = -1;
  private waitingForSamples = false;
  private ready = new Set<string>();
  private sampleCapacity = SCORE_CACHE_KEYS;
  private warming: Promise<void> | undefined;
  private gates = new Map<number, NoteGate>();
  private scoreSession: { id: number; time: number } | undefined;
  private presentation?: {
    delayMs: number;
    floor: number;
    tick: number;
    // Tempo changes and loop boundaries still in the output buffer.
    pending: (ScoreClock & {
      loop?: TabRange & { repeatBar?: number };
      priorRepeats?: Map<number, number>;
      progress?: {
        completedLoops: number;
        trainerBpm: number;
        completeLoop: boolean;
      };
    })[];
  };
  private presentationListener?: { remove(): void };
  private queued: QueuedNotes = new Map();
  private readonly upcoming: {
    notes: QueuedNotes;
    until: number;
    loop: TabRange;
    clock: ScoreClock;
    stop: number;
  }[] = [];
  private queuedUntil = 0;
  private tieHead = new WeakMap<TabNote, TabNote>();
  private scheduled(note: TabNote, batch?: Set<TabNote>, queued = this.queued) {
    if (queued.has(note)) return true;
    const head = this.tieHead.get(note);
    if (!head) return false;
    const event = queued.get(head);
    return event ? event.end > note.tick : !!batch?.has(head);
  }
  private late = new Map<number, TabNote>();
  private queueRevision = 0;
  private undoStack: Tablature[] = [];
  private redoStack: Tablature[] = [];
  private recordOriginal: Tablature | undefined;
  private recordTrackIndex = 0;
  private countInClock: CountInClock | undefined;
  private lastClickTick = -1;
  private readonly metronomeVoice: MetronomeVoice = {};
  private trainerBpm = 60;
  private completeLoop = true;
  private playbackTempo: number | undefined;
  private playedRepeats = new Map<number, number>();

  constructor(private onNotes: (notes: TabNote[]) => void) {}
  private enabled = [true];
  private defaults = [100];
  private level(slot: number, volumes?: number[]) {
    const part = scorePartIndex(slot);
    return volumes?.[part] ?? this.defaults[part] ?? 100;
  }
  private get score() {
    const tab = this.state.tab;
    if (
      (!tab.tracks?.length && !this.playbackTranspose) ||
      this.state.status === "recording"
    )
      return tab;
    if (this.playbackSource !== tab || !this.playbackDocument) {
      this.playbackSource = tab;
      const score = scorePlaybackTab(tab, true);
      // Shift sounding pitches only. Keep the saved tuning and fret positions intact.
      this.playbackDocument = this.playbackTranspose
        ? {
            ...score,
            tuning: (score.tuning ?? TAB_TUNING).map((pitch, slot) =>
              isDrumScoreSlot(tab, slot)
                ? pitch
                : pitch + this.playbackTranspose
            )
          }
        : score;
    }
    return this.playbackDocument;
  }
  // Adjacent lookahead windows visit the same notes repeatedly. The score
  // owns immutable notes, tuning and instrument assignments.
  private sampleKeys = new WeakMap<TabNote, string>();
  private lastPluck = new Map<number, TabNote>();
  private keyScore?: Tablature;
  private keyTempo = 0;
  private keyVolumes?: typeof this.state.practice.trackVolumes;
  private samePluck(a: TabNote, b: TabNote) {
    // The transport schedules measured attacks and releases separately.
    // Only the presence of attackSeconds changes an arpeggio's sample.
    if ((a.attackSeconds === undefined) !== (b.attackSeconds === undefined))
      return false;
    for (const key in a) {
      const field = key as keyof TabNote;
      if (
        field === "tick" ||
        field === "techniques" ||
        field === "attackSeconds" ||
        field === "soundingSeconds" ||
        field === "offsetEvidence" ||
        field === "gateRatio" ||
        field === "ringTicks"
      )
        continue;
      if (a[field] !== b[field]) return false;
    }
    for (const key in b) if (!(key in a)) return false;
    const left = a.techniques;
    const right = b.techniques;
    return (
      left === right ||
      !!(
        left &&
        right &&
        left.length === right.length &&
        left.every((technique, i) => technique === right[i])
      )
    );
  }
  private keyFor(note: TabNote) {
    const { tab, practiceBpm, practice } = this.state;
    if (
      this.keyScore !== tab ||
      this.keyTempo !== practiceBpm ||
      this.keyVolumes !== practice.trackVolumes
    ) {
      this.keyScore = tab;
      this.keyTempo = practiceBpm;
      this.keyVolumes = practice.trackVolumes;
      this.sampleKeys = new WeakMap();
      this.lastPluck.clear();
    }
    const cached = this.sampleKeys.get(note);
    if (cached !== undefined) return cached;
    // Each score slot has an open string and 24 frets.
    const id = note.string * 25 + note.fret;
    const previous = this.lastPluck.get(id);
    let key =
      previous && this.samePluck(previous, note)
        ? this.sampleKeys.get(previous)
        : undefined;
    if (key === undefined) {
      key = this.sampleKey(note);
      if (!previous && this.lastPluck.size >= MAX_SCORE_KEYS)
        this.lastPluck.clear();
      this.lastPluck.set(id, note);
    }
    this.sampleKeys.set(note, key);
    return key;
  }
  private sampleKey(note: TabNote) {
    const volume = this.level(note.string, this.state.practice.trackVolumes);
    if (isDrumScoreSlot(this.state.tab, note.string))
      return drumScoreKey(
        drumLane(physicalScoreString(note.string), note.fret),
        volume
      );
    if (isBassScoreSlot(this.state.tab, note.string))
      return bassNoteKey(
        note,
        physicalScoreString(note.string),
        this.score.tuning![note.string],
        volume
      );
    return guitarNoteKey(
      note,
      this.state.practiceBpm,
      this.score.tuning,
      volume,
      physicalScoreString(note.string)
    );
  }
  private noteEnd(note: TabNote) {
    const lane = physicalScoreString(note.string);
    if (lane >= 4 && isDrumScoreSlot(this.state.tab, note.string)) {
      // Cymbals ring past their written duration. Only the same kit can choke a hat.
      const strings = tabNotesByString(this.score.notes);
      const nextHit = (slot: number) => {
        const hits = strings[slot] ?? [];
        return hits[tabEventOffset(hits, note.tick, true)]?.tick ?? Infinity;
      };
      const next = Math.min(
        nextHit(note.string),
        lane === 4 ? nextHit(note.string - 1) : Infinity
      );
      const tail = note.tick + this.rate() * (lane === 4 ? 6000 : 10000);
      const end = Math.min(next, tail);
      if (
        performanceAudio.extendedScoreQueue ||
        !performanceAudio.scoreSchedulingSupported
      )
        return end;
      return Math.min(next, tabPlaybackEnd(this.score, note));
    }
    note = tabRingingHead(this.score.notes, note);
    const score = this.state.tab;
    if (
      !score.tracks?.length ||
      (!note.tie && !note.techniques?.includes("letRing"))
    )
      return tabPlaybackEnd(this.score, note);
    if (note.string < 6) return tabPlaybackEnd(score, note);
    const track = score.tracks[Math.floor((note.string - 1) / 6) - 1];
    return tabPlaybackEnd(
      {
        ...track,
        barCount: score.barCount,
        beatsPerBar: score.beatsPerBar,
        beatUnit: score.beatUnit
      },
      { ...note, string: physicalScoreString(note.string) }
    );
  }
  private showNotes(notes: TabNote[]) {
    const guitarNotes = notes.filter(
      (note) => !isDrumScoreSlot(this.state.tab, note.string)
    );
    this.onNotes(
      this.state.tab.tracks?.length
        ? guitarNotes.map((note) =>
            note.string < 6
              ? note
              : { ...note, string: physicalScoreString(note.string) }
          )
        : guitarNotes
    );
  }

  getSnapshot = () => this.state;
  getControlsSnapshot = () => this.controls;
  getPosition = () => this.presentation?.tick ?? this.state.tick;
  private visualTick(time: number) {
    const presentation = this.presentation;
    if (!presentation) return this.scoreTick(this.performedAt(time));
    const audible = time - presentation.delayMs;
    // Only advancePresentation commits a wrap and resets the cursor floor.
    // A revised timestamp can arrive before the boundary timer runs.
    const prior = presentation.pending.find(
      (change) => change.loop || audible < change.time
    );
    const performed = prior
      ? prior.performed + Math.min(0, audible - prior.time) * prior.rate
      : this.performedAt(audible);
    return Math.max(presentation.floor, this.scoreTick(performed));
  }
  private visualBoundary() {
    return (
      this.presentation?.pending.find((change) => change.loop)?.loop?.end ??
      this.nextScoreBoundary()
    );
  }
  getQueuedLoop = (rowEnd?: number) => {
    const pending = this.presentation?.pending;
    // Mount an earlier row while its audio is queued. Waiting until the
    // mixer switches passes can leave less than a frame to link the cursors.
    const pass = this.upcoming[0];
    if (rowEnd !== undefined && pending?.length === 0 && pass?.notes.size) {
      const at = this.getPosition();
      if (
        pass.loop.start < rowEnd &&
        rowEnd <= at &&
        at >= pass.loop.end - beatAt(this.state.tab, at)
      )
        return pass.loop;
    }
    return pending?.length === 1 && this.queued.size
      ? pending[0].loop
      : undefined;
  };
  getPlaybackMotion = (end: number) => {
    if (this.state.status !== "playing" || this.waitingForSamples) return;
    const boundary = Math.min(end, this.visualBoundary());
    const until = this.timeAt(boundary, this.presentation);
    // The mixer may already be on the next pass. Give the native animation
    // its frames without publishing the wrap to controls before it is audible.
    const output = this.presentation;
    const pass =
      output && !output.pending.length && this.upcoming[0]?.notes.size
        ? this.upcoming[0]
        : undefined;
    const loop = pass?.loop ?? this.getQueuedLoop();
    let continuation: (CursorMotion & { start: number }) | undefined;
    if (output && loop && loop.end === boundary) {
      const stop = Math.min(end, pass?.stop ?? this.nextScoreBoundary());
      const finish = this.timeAt(stop, undefined, pass?.clock) + output.delayMs;
      continuation = {
        start: loop.start,
        until: finish,
        tickAt: (at) =>
          at >= finish
            ? stop
            : Math.max(
                loop.start,
                this.scoreTick(
                  pass
                    ? pass.clock.performed + (at - until) * pass.clock.rate
                    : this.performedAt(at - output.delayMs)
                )
              )
      };
    }
    return {
      clock: this.clock,
      until,
      continuation,
      tickAt: (time: number) =>
        time >= until ? boundary : Math.min(boundary, this.visualTick(time))
    };
  };
  getPlaybackPosition = () =>
    this.state.status === "playing"
      ? Math.min(
          this.presentation ? this.visualTick(now()) : this.currentPosition(),
          this.visualBoundary()
        )
      : this.state.tick;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  private update(
    patch: Partial<Snapshot>,
    beforeNotify?: () => void,
    primed = false
  ) {
    if (this.preparationFrame !== undefined) {
      cancelAnimationFrame(this.preparationFrame);
      this.preparationFrame = undefined;
    }
    if (patch.tab && patch.tab !== this.state.tab) {
      this.enabled = audibleParts(patch.tab);
      this.defaults = defaultTrackVolumes(patch.tab);
    }
    this.state = { ...this.state, ...patch };
    this.state.practiceBpm =
      this.state.status === "recording" ||
      (this.state.status === "countingIn" &&
        this.state.countIn?.target === "record")
        ? this.state.tab.tempo
        : this.state.practice.trainer.enabled
          ? this.trainerBpm
          : (this.playbackTempo ?? this.state.tab.tempo) * this.state.speed;
    beforeNotify?.();
    if (Object.keys(patch).some((key) => key !== "tick"))
      this.refreshControls();
    if (patch.status === "preparing" && primed) {
      // Keep the transport locked immediately, but give native cache probes
      // one full frame to finish before rendering the score in a transient
      // state. A pause, failure or new Play supersedes this snapshot.
      this.preparationFrame = requestAnimationFrame(() => {
        this.preparationFrame = requestAnimationFrame(() => {
          this.preparationFrame = undefined;
          this.listeners.forEach((listener) => listener());
        });
      });
      return;
    }
    this.listeners.forEach((listener) => listener());
  }
  private bounds(): TabRange {
    if (this.state.range) return this.state.range;
    if (this.boundedTab !== this.state.tab) {
      this.boundedTab = this.state.tab;
      this.tabEnd = tablatureLength(this.state.tab);
    }
    return { start: 0, end: this.tabEnd };
  }
  private rate(bpm = this.state.practiceBpm) {
    return (bpm * TAB_TICKS_PER_BEAT) / 60000;
  }
  private timeAt(
    tick: number,
    output?: TablatureTransport["presentation"],
    next?: ScoreClock
  ) {
    const performed = this.performanceTick(tick);
    const clock =
      next ?? output?.pending.find((change) => performed <= change.performed);
    const anchor = clock ?? this.clock;
    return (
      anchor.time +
      (performed - anchor.performed) / (clock?.rate ?? this.rate()) +
      (output?.delayMs ?? 0)
    );
  }
  private performedAt(time: number) {
    return this.clock.performed + (time - this.clock.time) * this.rate();
  }
  private nextPulseTick(position: number) {
    if (!this.state.practice.metronome) return Infinity;
    const tab = this.state.tab;
    const start = tab.grid ? barStart(tab, barAt(tab, position)) : 0;
    const ticks =
      beatAt(tab, position) /
      metronomeDivision(usePreferences.getState().metronome);
    return start + (Math.floor((position - start) / ticks + 1e-8) + 1) * ticks;
  }
  private scheduleAdvance(boundary: number, earlierOnly = false) {
    const tick = Math.min(
      this.score.notes[this.cursor]?.tick ?? Infinity,
      this.nextPulseTick(this.position),
      boundary
    );
    // The playhead may refresh every 25 ms, but an attack, click or loop
    // boundary between two refreshes has its own absolute musical deadline.
    const delay = this.cursorDelay(this.timeAt(tick));
    const at = now() + delay;
    if (earlierOnly && this.timer !== undefined) {
      if (at >= this.advanceAt) return;
      clearTimeout(this.timer);
    }
    this.advanceAt = at;
    this.timer = setTimeout(this.advance, delay);
  }
  private cursorDelay(deadline: number) {
    // A staff can end on a rest. Wake its successor on the audible bar
    // line even when there is no attack or metronome pulse there.
    const tab = this.state.tab;
    const nextBar = barStart(tab, barAt(tab, this.getPosition()) + 1);
    deadline = Math.min(deadline, this.timeAt(nextBar, this.presentation));
    if (this.presentation) {
      const { pending, delayMs } = this.presentation;
      const loop = pending.find((change) => change.loop);
      if (loop) deadline = Math.min(deadline, loop.time + delayMs);
    }
    return Math.max(
      1,
      Math.min(CURSOR_INTERVAL_MS, Math.ceil(deadline - now()))
    );
  }
  private currentPosition() {
    return this.state.status === "playing" && !this.waitingForSamples
      ? this.scoreTick(this.performedAt(now()))
      : this.position;
  }
  private updateFermatas() {
    if (this.fermataTab === this.state.tab) return;
    this.fermataTab = this.state.tab;
    const holds = new Map<number, number>();
    this.score.notes.forEach((note) => {
      if (!note.fermata) return;
      const duration = tabNoteDuration(note);
      const end = tabTickEnd(note.tick, duration);
      holds.set(end, Math.max(holds.get(end) ?? 0, duration));
    });
    let extra = 0;
    this.fermatas = [...holds]
      .sort(([a], [b]) => a - b)
      .map(([tick, duration]) => {
        extra += duration;
        return { tick, release: performedTick(this.state.tab, tick) + extra };
      });
  }
  private performanceTick(tick: number) {
    this.updateFermatas();
    const previous =
      this.fermatas[tabEventOffset(this.fermatas, tick, true) - 1];
    return (
      performedTick(this.state.tab, tick) +
      (previous
        ? previous.release - performedTick(this.state.tab, previous.tick)
        : 0)
    );
  }
  private scoreTick(performance: number) {
    this.updateFermatas();
    let low = 0,
      high = this.fermatas.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (this.fermatas[mid].release <= performance) low = mid + 1;
      else high = mid;
    }
    const previous = this.fermatas[low - 1];
    const next = this.fermatas[low];
    const raw = musicalTick(
      this.state.tab,
      performance -
        (previous
          ? previous.release - performedTick(this.state.tab, previous.tick)
          : 0)
    );
    const tick =
      this.state.tab.grid && Math.abs(roundTabTick(raw) - raw) < 1e-8
        ? roundTabTick(raw)
        : raw;
    return next && tick >= next.tick ? Math.max(0, next.tick - 1 / 960) : tick;
  }
  private cancel(pauseScore = false) {
    this.cancelPlayPress();
    this.generation++;
    this.waitingForSamples = false;
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    this.controller?.abort();
    this.controller = undefined;
    this.reserveSamples(0);
    this.warming = undefined;
    this.preparedWindow = undefined;
    this.countInClock?.unsubscribe();
    this.countInClock = undefined;
    stopMetronomeSounds(this.metronomeVoice);
    // Only active or recently scheduled voices need a native stop. Iterating
    // every theoretical slot is O(track count) bridge calls even for silence.
    const sounding = new Set([0, 1, 2, 3, 4, 5]);
    for (const string of this.gates.keys()) sounding.add(string);
    for (const note of this.queued.keys()) sounding.add(note.string);
    this.cancelScoreQueue(undefined, pauseScore);
    this.clearGates();
    if (["playing", "preparing", "countingIn"].includes(this.state.status)) {
      for (const string of sounding)
        if (string !== TAB_METRONOME_SLOT)
          performanceAudio.stopGuitarString(string);
      this.onNotes([]);
    }
  }
  private clearGates() {
    this.gates.forEach((gate) => clearTimeout(gate.timer));
    this.gates.clear();
  }
  private cancelScoreQueue(position?: number, pauseScore = false) {
    const keepAtMs: number[] = [];
    const held: Pick<NoteGate, "note" | "end" | "voice">[] = [];
    if (position === undefined) this.queued.clear();
    else {
      // The bridge and the output device can straddle an attack at a tempo
      // change. Transfer only the exact currently sounding score voice to JS.
      for (const [note, { end, voice }] of this.queued) {
        if (note.tick > position) this.queued.delete(note);
        else if (end > position && voice.session === this.scoreSession?.id) {
          while (keepAtMs.length < (note.string < 6 ? 6 : note.string + 1))
            keepAtMs.push(-1);
          keepAtMs[note.string] = voice.atMs;
          held.push({ note, end, voice });
        }
      }
    }
    if (this.scoreSession) {
      if (pauseScore && performanceAudio.pauseScoreNotes)
        performanceAudio.pauseScoreNotes(this.scoreSession.id);
      else performanceAudio.cancelScoreNotes(this.scoreSession.id, keepAtMs);
    }
    this.scoreSession = undefined;
    this.presentationListener?.remove();
    this.presentationListener = undefined;
    // A live handoff changes future events, not the audio already buffered.
    if (position === undefined) this.presentation = undefined;
    this.queuedUntil = 0;
    this.upcoming.length = 0;
    this.queueRevision++;
    // The replacement queue must not wait on a discarded preload window.
    if (performanceAudio.extendedScoreQueue) this.warming = undefined;
    this.late.clear();
    this.preparedWindow = undefined;
    return held;
  }
  private scoreGate(index: number, boundary: number) {
    const { notes } = this.score;
    const note = notes[index];
    const gate = this.gates.get(note.string);
    if (
      this.late.has(note.string) ||
      (note.tie && !performanceAudio.extendedScoreQueue) ||
      (gate && (!gate.voice || gate.end > note.tick))
    )
      return undefined;
    const end = Math.min(boundary, this.noteEnd(note));
    // A tie is one native attack. Its written continuations still drive
    // the cursor, but must not block the rest of the band from queuing.
    if (note.tie || note.techniques?.includes("letRing")) {
      const lane = tabNotesByString(notes)[note.string];
      let previous = note;
      for (
        let i = tabEventOffset(lane, note.tick, true);
        i < lane.length && lane[i].tick < end;
        i++
      ) {
        const next = lane[i];
        if (!continuesTie(previous, next)) return undefined;
        this.tieHead.set(next, note);
        previous = next;
      }
      return end;
    }
    // Keep the small bounded scan for ordinary notes without a string index.
    for (
      let next = index + 1;
      next < notes.length && notes[next].tick < end;
      next++
    ) {
      if (notes[next].string === note.string) return undefined;
      if (next - index > 32) {
        // Many other parts can play under one sustained note.
        const lane = tabNotesByString(notes)[note.string];
        const following = lane[tabEventOffset(lane, note.tick, true)];
        return following && following.tick < end ? undefined : end;
      }
    }
    return end;
  }
  private fillScoreQueue(
    position: number,
    boundary: number,
    held?: TabNote[],
    next?: ScoreClock & { pass: number },
    opening = false
  ) {
    if (!performanceAudio.scoreSchedulingSupported || position >= boundary)
      return;
    const { notes } = this.score;
    if (!next) {
      // A late JS frame may still have to account for written continuations
      // of a tie that the native player has already finished.
      const unreadTick = notes[this.cursor]?.tick ?? Infinity;
      for (const [note, { end }] of this.queued) {
        if (
          note.tick <= this.consumedTick &&
          end <= position &&
          (!note.tie || end <= unreadTick)
        )
          this.queued.delete(note);
      }
    }
    // Both passes can reference the very same TabNote objects. Keep ownership
    // separate while scheduling their attacks against one native epoch.
    const pass = next && this.upcoming[next.pass];
    const queued = pass?.notes ?? this.queued;
    let index = pass?.until ?? Math.max(this.cursor, this.queuedUntil);
    while (index < notes.length && queued.has(notes[index])) index++;
    const startClock = opening && !this.scoreSession;
    const time = startClock ? this.clock.time : now();
    const horizon = time + scoreLookahead();
    const maxGate = performanceAudio.extendedScoreQueue ? 60000 : 250;
    if (
      !held &&
      (index >= notes.length ||
        notes[index].tick >= boundary ||
        this.timeAt(notes[index].tick, undefined, next) > horizon)
    )
      return;
    const latestDue = notes[this.noteOffset(position, true) - 1]?.tick;
    const epoch = this.scoreSession?.time ?? time;
    const events: ScheduledScoreNote[] = [];
    const tied = new Set<TabNote>();
    const entries: { note: TabNote; end: number }[] = [];
    const limit = performanceAudio.extendedScoreQueue ? MAX_QUEUED_NOTES : 128;
    let capacity = limit - this.queued.size;
    for (const staged of this.upcoming) capacity -= staged.notes.size;
    let firstPending: number | undefined;
    let pendingParts: Set<number> | undefined;
    const append = (i: number, attack: number) => {
      const note = notes[i];
      const end = this.scoreGate(i, boundary);
      if (end === undefined) return false;
      const release = this.timeAt(end, undefined, next);
      if (release <= time || release - attack > maxGate) return false;
      const key = this.keyFor(note);
      if (!this.ready.has(key)) return false;
      events.push({
        key,
        string: note.string,
        atMs: Math.max(time, attack) - epoch,
        endMs: release - epoch
      });
      if (note.tie) tied.add(note);
      entries.push({ note, end });
      return true;
    };
    // A JS stop timer would block the next attack on this string and every
    // later group. Give the queue the remaining sustain at the new origin.
    held?.forEach((note) => {
      const i = notes.indexOf(note, this.noteOffset(note.tick));
      if (events.length >= capacity || !append(i, time))
        this.sound(note, position, boundary);
    });
    while (index < notes.length && events.length < capacity) {
      const tick = notes[index].tick;
      if (tick >= boundary || (latestDue !== undefined && tick < latestDue))
        break;
      const attack = this.timeAt(tick, undefined, next);
      if (attack > horizon || attack < time - MAX_LATENESS_MS) break;
      const groupStart = index;
      const group = this.noteOffset(tick, true);
      const groupOffset = events.length;
      // Submit a simultaneous chord as a unit. A missing sample or an older
      // JS release on the same string leaves the chord with the live transport.
      for (; index < group; index++) {
        const note = notes[index];
        if (
          !this.enabled[scorePartIndex(note.string)] ||
          this.scheduled(note, tied, queued)
        )
          continue;
        if (
          events.length >= capacity ||
          pendingParts?.has(scorePartIndex(note.string)) ||
          !append(index, attack)
        )
          break;
      }
      if (index < group) {
        const blocked = notes[index];
        for (let i = groupOffset; i < entries.length; i++)
          tied.delete(entries[i].note);
        events.length = groupOffset;
        entries.length = groupOffset;
        index = groupStart;
        if (
          !performanceAudio.extendedScoreQueue ||
          !this.state.tab.tracks?.length ||
          (!pendingParts?.has(scorePartIndex(blocked.string)) &&
            this.ready.has(this.keyFor(blocked))) ||
          group - groupStart >= capacity - events.length
        )
          break;
        // Retry the entire chord on the next refill. Reserve its slots and
        // keep later attacks on those parts behind it, leaving other parts free.
        firstPending ??= groupStart;
        pendingParts ??= new Set<number>();
        capacity -= group - groupStart;
        for (; index < group; index++) {
          const part = scorePartIndex(notes[index].string);
          if (this.enabled[part]) pendingParts.add(part);
        }
      }
    }
    if (!events.length) return;
    if (!this.scoreSession) {
      // Fast Refresh replaces this module while both native queues retain
      // their cancelled session IDs. Keep the sequence across module reloads.
      const id = (runtime.__freeTuneScoreSessionId ?? 0) + 1;
      runtime.__freeTuneScoreSessionId = id;
      this.scoreSession = { id, time: epoch };
      this.presentationListener = performanceAudio.listenScoreDelay?.(
        ({ session, delayMs }) => {
          if (
            session !== this.scoreSession?.id ||
            !Number.isFinite(delayMs) ||
            delayMs <= 0 ||
            delayMs === this.presentation?.delayMs
          )
            return;
          // Only the visual clock trails the mixer. Never move back if the
          // first hardware timestamp arrives after animation has started.
          const floor = this.getPlaybackPosition();
          this.presentation = {
            delayMs,
            floor,
            tick: roundTabTick(floor),
            pending: this.presentation?.pending ?? []
          };
          // A shorter route can put a buffered downbeat in the past. Commit
          // it before subscribers sample the new clock for native animation.
          this.clock = { ...this.clock };
          // The boundary timer may be late or still target the old output
          // deadline. Commit the wrap or finish before publishing a tick.
          if (this.currentPosition() >= this.bounds().end) {
            if (this.timer !== undefined) clearTimeout(this.timer);
            this.advance();
            return;
          }
          this.advancePresentation();
          // A revised output clock can move the next staff or wrap ahead of
          // the pending timer. Preserve the next unprocessed attack and pulse.
          if (this.timer !== undefined)
            this.scheduleAdvance(this.nextScoreBoundary(), true);
          this.listeners.forEach((listener) => listener());
        }
      );
    }
    // The opening batch is relative to the playhead. Start both clocks
    // when it is ready, after indexing and subscribing to the output clock.
    // Count-ins, repeats and refills already have an absolute deadline.
    const submitted = now();
    if (startClock) {
      this.clock.time = submitted;
      this.scoreSession.time = submitted;
    }
    performanceAudio.scheduleScoreNotes(
      this.scoreSession.id,
      submitted - this.scoreSession.time,
      events
    );
    const session = this.scoreSession.id;
    entries.forEach(({ note, end }, i) =>
      queued.set(note, { end, voice: { session, atMs: events[i].atMs } })
    );
    if (pass) pass.until = firstPending ?? index;
    else this.queuedUntil = firstPending ?? index;
  }
  private scheduleRelease(note: TabNote, end: number, voice?: ScoreVoice) {
    const previous = this.gates.get(note.string);
    if (previous) clearTimeout(previous.timer);
    const gate: NoteGate = {
      voice,
      note,
      end,
      timer: setTimeout(
        () => {
          // A previous release must never stop a later attack on this string.
          if (this.gates.get(note.string) !== gate) return;
          this.gates.delete(note.string);
          if (voice)
            performanceAudio.releaseScoreString(
              voice.session,
              note.string,
              voice.atMs
            );
          else performanceAudio.stopGuitarString(note.string);
        },
        Math.max(0, Math.ceil(this.timeAt(end) - now()))
      )
    };
    this.gates.set(note.string, gate);
  }
  private sound(note: TabNote, position: number, end: number) {
    const previous = this.gates.get(note.string);
    if (
      !(
        previous?.note.tie &&
        previous.note.fret === note.fret &&
        previous.end > position
      )
    )
      performanceAudio.guitarString(this.keyFor(note), note.string);
    this.scheduleRelease(note, Math.min(this.noteEnd(note), end));
  }
  setActive = (active: boolean) => {
    if (this.active === active) return;
    this.active = active;
    if (!active) this.pause();
  };
  // A new document can remain idle indefinitely. Drop the old playback
  // references now instead of waiting for another Play to overwrite them.
  private releasePlaybackData() {
    this.boundedTab = undefined;
    this.playbackSource = undefined;
    this.playbackDocument = undefined;
    this.fermataTab = undefined;
    this.fermatas.length = 0;
    this.indexedTab = undefined;
    this.notesByKey.clear();
    if (!this.keyScore) return;
    this.keyScore = undefined;
    this.keyVolumes = undefined;
    this.lastPluck.clear();
    this.sampleKeys = new WeakMap();
    this.tieHead = new WeakMap();
  }
  private applyTab(tab: Tablature, transpose = 0) {
    this.cancel();
    this.releasePlaybackData();
    this.playbackTranspose = transpose;
    this.playbackTempo = undefined;
    this.playedRepeats.clear();
    this.position = 0;
    this.consumedTick = -1;
    this.recordStart = undefined;
    this.recordOriginal = undefined;
    this.lastClickTick = -1;
    this.trainerBpm = this.state.practice.trainer.startBpm;
    this.completeLoop = true;
    this.update({
      tab,
      range: null,
      tick: 0,
      status: "idle",
      error: null,
      completedLoops: 0,
      countIn: null,
      canUndo: this.undoStack.length > 0,
      canRedo: this.redoStack.length > 0
    });
  }
  private remember(tab: Tablature) {
    this.undoStack.push(tab);
    if (this.undoStack.length > HISTORY_LIMIT) this.undoStack.shift();
    this.redoStack = [];
  }
  commitEditorTab = (value: Tablature): Tablature | undefined => {
    const tab = normalizeTablature(value, this.state.tab);
    if (!tab) return undefined;
    this.stopRecording();
    if (sameTablature(tab, this.state.tab)) {
      if (this.state.error) this.update({ error: null });
      return this.state.tab;
    }
    this.remember(this.state.tab);
    this.applyTab(tab);
    return tab;
  };
  toggleTrackMix = (index: number, key: "muted" | "solo") => {
    const previous = this.state.tab;
    if (
      index < 0 ||
      index > (previous.tracks?.length ?? 0) ||
      this.state.status === "recording"
    )
      return;
    const part = tablatureTrack(previous, index);
    const tab = replaceTablatureTrack(previous, index, {
      ...part,
      [key]: !part[key]
    });
    // Mute is a routing change. Retain the merged timeline, sample keys,
    // repeat state and playback clock, including during startup.
    if (this.playbackSource === previous) this.playbackSource = tab;
    if (this.fermataTab === previous) this.fermataTab = tab;
    if (this.boundedTab === previous) this.boundedTab = tab;
    // The preload index only contains audible parts.
    this.cancelPlayPress();
    this.indexedTab = undefined;
    this.update({ tab }, () => {
      if (this.countInClock?.target === "play") {
        this.preparedWindow = undefined;
        this.wakeCountIn();
        return;
      }
      if (this.state.status !== "playing" || this.waitingForSamples) return;
      const position = this.currentPosition();
      for (const gate of this.cancelScoreQueue(position))
        this.scheduleRelease(gate.note, gate.end, gate.voice);
      for (const [slot, gate] of this.gates) {
        if (this.enabled[scorePartIndex(slot)]) continue;
        clearTimeout(gate.timer);
        this.gates.delete(slot);
        performanceAudio.stopGuitarString(slot);
      }
      this.primeScoreQueue(position);
    });
  };
  setTab = (value: Tablature): boolean => {
    if (this.commitEditorTab(value)) return true;
    this.update({ error: "TabInvalidData" });
    return false;
  };
  replaceTab = (
    value: Tablature,
    onApplied?: (normalized: Tablature) => void,
    transpose = 0
  ): boolean =>
    this.replaceScore(normalizeTablature(value), transpose, onApplied);
  loadEditorTab = (
    value: Tablature,
    onApplied?: (normalized: Tablature) => void
  ) => this.replaceScore(editorTablatureSnapshot(value), 0, onApplied);
  private replaceScore(
    tab: Tablature | undefined,
    transpose: number,
    onApplied?: (normalized: Tablature) => void
  ) {
    if (!tab) {
      this.update({ error: "TabInvalidData" });
      return false;
    }
    this.undoStack = [];
    this.redoStack = [];
    this.applyTab(tab, transpose);
    onApplied?.(tab);
    return true;
  }
  undo = () => {
    this.stopRecording();
    const previous = this.undoStack.pop();
    if (!previous) return;
    this.redoStack.push(this.state.tab);
    this.applyTab(previous);
  };
  redo = () => {
    this.stopRecording();
    const next = this.redoStack.pop();
    if (!next) return;
    this.undoStack.push(this.state.tab);
    this.applyTab(next);
  };
  private resetAttacksAt(position: number) {
    this.consumedTick = position - 1;
    this.lastClickTick = position - 1 / 960;
  }
  private pendingProgress() {
    // Several short passes may still be buffered. The earliest pending
    // boundary holds the progress of the pass the player actually hears.
    return this.presentation?.pending.find((change) => change.progress)
      ?.progress;
  }
  private refreshControls() {
    // The mixer plans the next pass before its downbeat reaches the listener.
    const progress = this.pendingProgress();
    this.controls = progress
      ? {
          ...this.state,
          completedLoops: progress.completedLoops,
          practiceBpm: this.state.practice.trainer.enabled
            ? progress.trainerBpm
            : this.state.practiceBpm
        }
      : this.state;
  }
  private audibleProgress(time: number) {
    this.advancePresentation(time);
    return this.pendingProgress();
  }
  pause = () => {
    if (this.state.status === "recording") {
      this.stopRecording();
      return;
    }
    const bounds = this.bounds();
    const time = now();
    const progress = this.audibleProgress(time);
    if (this.presentation) {
      // Undo unheard boundaries newest first. A range wrap resets the
      // written repeats, so restore that pass before undoing its repeats.
      const { pending } = this.presentation;
      for (let i = pending.length - 1; i >= 0; i--) {
        const { loop, priorRepeats } = pending[i];
        if (priorRepeats) this.playedRepeats = priorRepeats;
        if (loop?.repeatBar === undefined) continue;
        const passes = this.playedRepeats.get(loop.repeatBar);
        if (passes) this.playedRepeats.set(loop.repeatBar, passes - 1);
      }
    }
    let position = this.presentation
      ? this.visualTick(time)
      : this.currentPosition();
    if (progress) {
      this.trainerBpm = progress.trainerBpm;
      this.completeLoop = progress.completeLoop;
    }
    if (this.presentation) {
      // The mixer may already have dispatched attacks beyond the audible
      // cursor. Resume from that cursor when rebuilding the cancelled queue.
      this.resetAttacksAt(position);
    }
    const repeat =
      this.state.status === "playing" ? this.nextRepeat(bounds) : undefined;
    if (repeat && position >= barStart(this.state.tab, repeat.endBar + 1))
      position = this.consumeRepeat(repeat.startBar);
    this.position =
      this.state.loop && position >= bounds.end
        ? bounds.start +
          ((position - bounds.start) % (bounds.end - bounds.start))
        : Math.min(bounds.end, position);
    if (this.state.loop && position >= bounds.end) {
      this.consumedTick = bounds.start - 1;
      this.lastClickTick = this.position - 1 / 960;
      // No completed iteration is credited for an interruption before advance.
      this.completeLoop = this.position === bounds.start;
    }
    this.cancel(true);
    this.update({
      status: "idle",
      completedLoops: progress?.completedLoops ?? this.state.completedLoops,
      tick: roundTabTick(this.position),
      countIn: null
    });
  };
  rewind = () => {
    this.seek(this.bounds().start);
  };
  seek = (tick: number, keepPlaying = false) => {
    if (!Number.isFinite(tick)) return;
    const resume = keepPlaying && this.state.status === "playing";
    if (!resume) this.pause();
    this.playedRepeats.clear();
    const bounds = this.bounds();
    this.position = Math.max(
      bounds.start,
      Math.min(bounds.end, roundTabTick(tick))
    );
    this.resetAttacksAt(this.position);
    this.completeLoop = this.position === bounds.start;
    if (resume) {
      // Jump within the current performance without another count-in or
      // resetting the practice tempo. begin cancels the previous note queue.
      const progress = this.audibleProgress(now());
      if (progress) {
        this.trainerBpm = progress.trainerBpm;
        this.update({ completedLoops: progress.completedLoops });
      }
      void this.begin(this.position, false, true);
      return;
    }
    this.trainerBpm = this.state.practice.trainer.startBpm;
    this.update({ tick: this.position, completedLoops: 0 });
  };
  private rebasePlayback(patch: Partial<Snapshot>) {
    this.cancelPlayPress();
    // An explicit trainer reset supersedes progress from the old settings.
    if (patch.completedLoops !== undefined && this.presentation)
      for (const change of this.presentation.pending) delete change.progress;
    if (this.waitingForSamples) {
      this.update(patch);
      void this.begin(this.position, false, true);
      return;
    }
    if (["countingIn", "preparing"].includes(this.state.status)) this.pause();
    if (this.state.status === "playing") {
      // Keep already sounding voices alive; only their musical release time
      // changes. Pausing here would lose the remainder of a sustained note.
      const time = now();
      const performed = this.performedAt(time);
      const rate = this.rate();
      const position = this.scoreTick(performed);
      this.position = position;
      // The repeat search still starts where this pass began. A delayed
      // timer may not have processed the boundary reached before retiming.
      this.clock = { ...this.clock, time, performed };
      const gates = [
        ...this.gates.values(),
        ...this.cancelScoreQueue(position)
      ];
      this.update({ ...patch, tick: roundTabTick(position) }, () => {
        if (this.presentation && rate !== this.rate())
          this.presentation.pending.push({ time, performed, rate });
        gates.forEach((gate) =>
          this.scheduleRelease(gate.note, gate.end, gate.voice)
        );
        this.primeScoreQueue(position);
      });
      if (this.timer !== undefined) clearTimeout(this.timer);
      this.advance();
      return;
    }
    this.update(patch);
  }
  setPlaybackTempo = (tempo: number) => {
    if (!Number.isFinite(tempo) || tempo < 40 || tempo > 200) return;
    if (tempo === (this.playbackTempo ?? this.state.tab.tempo)) return;
    this.playbackTempo = tempo;
    this.rebasePlayback({ practiceBpm: tempo });
  };
  setSpeed = (speed: number) => {
    if (!Number.isFinite(speed) || speed < 0.25 || speed > 2) return;
    if (speed === this.state.speed && !this.state.practice.trainer.enabled)
      return;
    const practice = this.state.practice;
    this.trainerBpm = practice.trainer.startBpm;
    this.rebasePlayback({
      speed,
      completedLoops: 0,
      practice: {
        ...practice,
        trainer: { ...practice.trainer, enabled: false }
      }
    });
  };
  setLoop = (loop: boolean) => {
    if (loop === this.state.loop) return;
    const practice = this.state.practice;
    this.rebasePlayback({
      loop,
      ...(!loop && practice.trainer.enabled
        ? {
            completedLoops: 0,
            practice: {
              ...practice,
              trainer: { ...practice.trainer, enabled: false }
            }
          }
        : {})
    });
  };
  setPractice = (settings: TabPracticeSettings) => {
    const wasEnabled = this.state.practice.metronome;
    const practice = normalizeTabPractice(settings);
    if (JSON.stringify(practice) === JSON.stringify(this.state.practice))
      return;
    this.indexedTab = undefined;
    const trainerChanged =
      JSON.stringify(practice.trainer) !==
      JSON.stringify(this.state.practice.trainer);
    if (trainerChanged) {
      this.trainerBpm = practice.trainer.startBpm;
      this.completeLoop = this.currentPosition() === this.bounds().start;
    }
    this.rebasePlayback({
      practice,
      ...(trainerChanged ? { completedLoops: 0 } : {}),
      loop: practice.trainer.enabled || this.state.loop
    });
    if (!practice.metronome) stopMetronomeSounds(this.metronomeVoice);
    else if (
      !wasEnabled &&
      (this.state.status === "playing" || this.state.status === "recording")
    )
      this.prepareClick();
    if (
      this.state.status === "recording" &&
      practice.metronome &&
      this.recordStart === undefined
    ) {
      this.recordStart = now();
      this.recordProgress();
    }
  };
  setRange = (range: TabRange | null, enableLoop = false) => {
    if (
      range &&
      (!Number.isFinite(range.start) ||
        !Number.isFinite(range.end) ||
        Math.abs(range.start * 960 - Math.round(range.start * 960)) > 0.00001 ||
        Math.abs(range.end * 960 - Math.round(range.end * 960)) > 0.00001 ||
        range.start < 0 ||
        range.end > tablatureLength(this.state.tab) ||
        range.start >= range.end)
    ) {
      this.update({ error: "TabInvalidRange" });
      return;
    }
    const resume = ["preparing", "playing"].includes(this.state.status);
    this.pause();
    this.playedRepeats.clear();
    this.update({
      // Changing the loop after play() starts would cancel sample preparation.
      loop: enableLoop || this.state.loop,
      range: range && {
        start: roundTabTick(range.start),
        end: roundTabTick(range.end)
      },
      error: null
    });
    const bounds = this.bounds();
    this.position = bounds.start;
    this.consumedTick = bounds.start - 1;
    this.lastClickTick = bounds.start - 1 / 960;
    this.trainerBpm = this.state.practice.trainer.startBpm;
    this.completeLoop = true;
    this.update({ tick: this.position, completedLoops: 0 });
    if (resume) void this.play();
  };

  private noteOffset(tick: number, after = false) {
    return tabEventOffset(this.score.notes, tick, after);
  }
  private heldNotes(position: number, attacksFrom = position): TabNote[] {
    const { notes } = this.score;
    if (
      !notes.length ||
      notes[0].tick > position ||
      (notes[0].tick >= attacksFrom && notes[0].tick > this.consumedTick)
    )
      return [];
    const held: TabNote[] = [];
    for (const lane of tabNoteLanes(notes)) {
      const note = lane[tabEventOffset(lane, position, true) - 1];
      if (!note) continue;
      if (
        this.enabled[scorePartIndex(note.string)] &&
        !isDrumScoreSlot(this.state.tab, note.string) &&
        this.noteEnd(note) > position &&
        (note.tick < attacksFrom || note.tick <= this.consumedTick)
      )
        held.push(note);
    }
    return held;
  }
  private restoreHeld(
    position: number,
    attacksFrom = position,
    opening = false
  ): boolean {
    const notes = this.heldNotes(position, attacksFrom);
    if (notes.some((note) => !this.ready.has(this.keyFor(note)))) {
      void this.begin(position);
      return false;
    }
    try {
      // The native sampler cannot seek into a note. Rearticulate only voices
      // that are still sustained, and release them after their remaining time.
      if (
        notes.length &&
        performanceAudio.scoreSchedulingSupported &&
        performanceAudio.extendedScoreQueue
      )
        this.fillScoreQueue(
          position,
          this.nextScoreBoundary(),
          notes,
          undefined,
          opening
        );
      else
        notes.forEach((note) => this.sound(note, position, this.bounds().end));
      if (notes.length) this.showNotes(notes);
    } catch {
      this.fail();
      return false;
    }
    return true;
  }
  private window(
    latestAttack?: number,
    position = this.position,
    cursor = this.cursor
  ) {
    const { notes } = this.score;
    // The native sample cache is intentionally bounded, regardless of how
    // many parts share the score. Keep room for live playing and the click.
    const maxKeys = Math.min(
      24,
      Math.max(
        performanceAudio.extendedScoreQueue ? 18 : WINDOW_KEYS,
        ((this.state.tab.tracks?.length ?? 0) + 1) * 6
      )
    );
    const bounds = this.bounds();
    const desired = new Map<string, TabNote>();
    const chordKeys = performanceAudio.setScoreSampleCount
      ? MAX_SCORE_KEYS
      : SCORE_CACHE_KEYS;
    if (
      latestAttack === undefined &&
      (performanceAudio.extendedScoreQueue || this.late.size)
    ) {
      // Accepted native events retain their own audio. Warm past them rather
      // than keeping four seconds of dense music in the sample cache.
      for (const note of this.late.values()) {
        desired.set(this.keyFor(note), note);
        if (desired.size >= chordKeys) return { desired, complete: false };
      }
    } else {
      this.heldNotes(position).forEach((note) =>
        desired.set(this.keyFor(note), note)
      );
    }
    const first = this.noteOffset(bounds.start);
    const limit = Math.min(
      this.noteOffset(bounds.end),
      latestAttack === undefined
        ? notes.length
        : this.noteOffset(latestAttack, true)
    );
    const add = (start: number) => {
      let offset = Math.max(start, first);
      // Most phrases fill the audio cache in a few beats. Read those notes
      // directly, without computing sample keys for the entire score.
      const indexed =
        latestAttack === undefined &&
        this.indexedTab === this.score &&
        this.indexedBpm === this.state.practiceBpm &&
        offset >= this.indexedFrom &&
        offset < this.indexedUntil &&
        this.notesByKey.size <= chordKeys;
      const scanEnd =
        latestAttack !== undefined
          ? limit
          : indexed
            ? offset
            : Math.min(limit, offset + maxKeys * 4);
      // A dense first chord must fit as a unit. Use the remaining score
      // slots for that attack only, without widening ordinary lookahead.
      let firstTick: number | undefined;
      const full = (note: TabNote) => {
        firstTick ??= note.tick;
        return (
          desired.size >= maxKeys &&
          (desired.size >= chordKeys || note.tick !== firstTick)
        );
      };
      for (; offset < scanEnd; offset++) {
        const note = notes[offset];
        if (!this.enabled[scorePartIndex(note.string)]) continue;
        if (full(note)) return;
        const key = this.keyFor(note);
        if (!desired.has(key)) desired.set(key, note);
      }
      if (offset >= limit || desired.size >= chordKeys) return;
      // Index only the repeated phrase needed to fill the cache. Later
      // windows reuse its occurrences and extend it as the cursor moves.
      if (indexed) {
        const upcoming: Array<{ key: string; index: number }> = [];
        for (const [key, indices] of this.notesByKey) {
          if (desired.has(key)) continue;
          const index = indices[atOrAfter(indices, offset)];
          if (index !== undefined && index < limit)
            upcoming.push({ key, index });
        }
        upcoming.sort((a, b) => a.index - b.index);
        for (const { key, index } of upcoming) {
          if (full(notes[index])) return;
          desired.set(key, notes[index]);
        }
        offset = this.indexedUntil;
      } else {
        this.indexedTab = this.score;
        this.indexedBpm = this.state.practiceBpm;
        this.notesByKey.clear();
        this.indexedFrom = this.indexedUntil = Math.max(start, first);
      }
      for (; this.indexedUntil < limit; this.indexedUntil++) {
        const index = this.indexedUntil;
        const note = notes[index];
        if (!this.enabled[scorePartIndex(note.string)]) continue;
        if (index >= offset && full(note)) break;
        const key = this.keyFor(note);
        const occurrences = this.notesByKey.get(key);
        if (occurrences) occurrences.push(index);
        else this.notesByKey.set(key, [index]);
        if (!desired.has(key)) desired.set(key, note);
      }
    };
    add(cursor);
    if (
      latestAttack === undefined &&
      this.state.loop &&
      desired.size < maxKeys
    ) {
      for (const note of this.heldNotes(bounds.start)) {
        if (desired.size >= maxKeys) break;
        desired.set(this.keyFor(note), note);
      }
      add(0);
    }
    // All early exits require a full window. Below that limit we covered
    // the rest of the range, including the return to the loop start.
    return {
      desired,
      complete: latestAttack === undefined && desired.size < maxKeys
    };
  }
  private warmNote(
    note: TabNote,
    bpm: number,
    signal: AbortSignal,
    immediate = false,
    volumes = this.state.practice.trackVolumes
  ) {
    const volume = this.level(note.string, volumes);
    if (isDrumScoreSlot(this.state.tab, note.string))
      return prepareScoreDrum(
        drumLane(physicalScoreString(note.string), note.fret),
        signal,
        volume
      );
    if (isBassScoreSlot(this.state.tab, note.string))
      return prepareBassNote(
        note,
        physicalScoreString(note.string),
        this.score.tuning![note.string],
        volume,
        signal
      );
    return warmGuitar(
      [(this.score.tuning ?? TAB_TUNING)[note.string] + note.fret],
      440,
      signal,
      physicalScoreString(note.string),
      tabNoteExpression(note, bpm),
      immediate,
      true,
      volume
    );
  }
  private cancelPlayPress() {
    this.pressController?.abort();
    this.pressController = undefined;
  }
  primePlay = () => {
    if (!this.active || this.state.status !== "idle" || this.pressController)
      return;
    const bounds = this.bounds();
    const restart = this.position < bounds.start || this.position >= bounds.end;
    const position = restart ? bounds.start : this.position;
    const cursor = restart
      ? this.noteOffset(position)
      : this.startCursor(position);
    const ahead = Math.max(PRELOAD_LOOKAHEAD_MS, openingLookahead());
    const { desired: opening } = this.window(
      position + ahead * this.rate(),
      position,
      cursor
    );
    if (!opening.size) return;
    const controller = new AbortController();
    this.pressController = controller;
    const bpm = this.state.practiceBpm;
    const prime = async () => {
      // Only confirmed playback reserves extra native slots for wide chords.
      let remaining = SCORE_CACHE_KEYS;
      for (const note of opening.values()) {
        if (this.pressController !== controller || remaining-- === 0) return;
        await this.warmNote(note, bpm, controller.signal);
      }
    };
    // The confirmed Play path checks native residency, so eviction or a failed
    // speculative decode during a long press cannot silently lose an attack.
    void prime().catch(() => {});
  };
  releasePlayPress = () => {
    const held = this.pressController;
    if (!held) return;
    // Pressability dispatches press-out before the accepted press on release.
    queueMicrotask(() => {
      if (this.pressController === held) this.cancelPlayPress();
    });
  };
  private startCursor(position: number) {
    return Math.max(
      this.noteOffset(position),
      this.noteOffset(this.consumedTick, true)
    );
  }
  private reserveSamples(count: number) {
    const capacity = Math.max(
      SCORE_CACHE_KEYS,
      Math.min(MAX_SCORE_KEYS, count)
    );
    if (
      capacity === this.sampleCapacity ||
      !performanceAudio.setScoreSampleCount
    )
      return;
    // Trimming evicts the oldest native entries. Recheck residency on reuse.
    if (capacity < this.sampleCapacity) this.ready.clear();
    performanceAudio.setScoreSampleCount(capacity);
    this.sampleCapacity = capacity;
  }
  private prepare(signal: AbortSignal, generation: number, startup = false) {
    if (this.warming) return this.warming;
    const { start, end } = this.bounds();
    const { loop, practiceBpm: bpm, practice } = this.state;
    const volumes = practice.trackVolumes;
    const cursor =
      performanceAudio.extendedScoreQueue && !startup
        ? (this.upcoming[0]?.until ?? Math.max(this.cursor, this.queuedUntil))
        : this.cursor;
    const previous = this.preparedWindow;
    if (
      previous &&
      previous.volumes === volumes &&
      (previous.cursor === cursor ||
        (previous.complete && previous.cursor < cursor)) &&
      previous.start === start &&
      previous.end === end &&
      previous.loop === loop &&
      previous.bpm === bpm
    )
      return;
    const revision = this.queueRevision;
    const mix = this.enabled;
    // A seek, loop or live mix change invalidates the queued horizon.
    // Do not finish decoding a distant batch before returning to the beat.
    const obsolete = () =>
      signal.aborted ||
      generation !== this.generation ||
      (!startup &&
        performanceAudio.extendedScoreQueue &&
        revision !== this.queueRevision);
    const { desired, complete } = this.window(
      startup ? this.position + openingLookahead() * this.rate() : undefined,
      this.position,
      cursor
    );
    const requested = { complete, volumes, cursor, start, end, loop, bpm };
    // Both native caches move a prepared sample to the back on a hit.
    // Mirror that order, leaving four slots for concurrent preview/click
    // voices. Only touch an old resident if an incoming key would evict it.
    this.reserveSamples(desired.size);
    let missing = 0;
    for (const key of desired.keys()) if (!this.ready.has(key)) missing++;
    if (!missing) {
      if (!startup && !obsolete() && mix === this.enabled)
        this.preparedWindow = requested;
      return;
    }
    const protect: string[] = [];
    let replace = this.ready.size - this.sampleCapacity + missing;
    for (const key of this.ready) {
      if (replace <= 0) break;
      if (desired.has(key)) protect.push(key);
      else {
        this.ready.delete(key);
        replace--;
      }
    }
    const entries = desired.entries();
    const warmNext = async () => {
      for (const [key, note] of entries) {
        if (obsolete()) return;
        if (this.ready.has(key)) continue;
        await this.warmNote(
          note,
          requested.bpm,
          signal,
          startup,
          requested.volumes ?? []
        );
        if (obsolete()) return;
        this.ready.add(key);
      }
    };
    const work = (async () => {
      // These are cache hits. Submit native touches together so an entire
      // chord does not wait a bridge round trip per retained instrument.
      if (protect.length) {
        if (obsolete()) return;
        await Promise.all(
          protect.map((key) =>
            this.warmNote(
              desired.get(key)!,
              requested.bpm,
              signal,
              false,
              requested.volumes ?? []
            ).then(() => {
              if (obsolete()) return;
              this.ready.delete(key);
              this.ready.add(key);
            })
          )
        );
      }
      // Overlap one native decode/bridge round trip with the next voice.
      // Extended queues pin decoded samples ahead of long UI updates.
      if ((startup || performanceAudio.extendedScoreQueue) && desired.size > 1)
        await Promise.all(
          performanceAudio.extendedScoreQueue && !startup
            ? [warmNext(), warmNext(), warmNext(), warmNext()]
            : [warmNext(), warmNext()]
        );
      else await warmNext();
      if (!startup && !obsolete() && mix === this.enabled)
        this.preparedWindow = requested;
    })().catch((error) => {
      if (!obsolete()) throw error;
    });
    this.warming = work;
    void work
      .finally(() => {
        if (this.warming !== work) return;
        this.warming = undefined;
        // A routing change can arrive while the old mix is still loading.
        if (this.countInClock?.target === "play" && mix !== this.enabled)
          this.wakeCountIn();
      })
      .catch(() => {});
    return work;
  }
  private fail = (error = "TabPlaybackFailed") => {
    this.pause();
    this.update({ error });
  };
  private prepareClick() {
    prepareMetronomeSounds(
      this.metronomeVoice,
      usePreferences.getState().metronome
    );
  }
  private click(
    settings: MetronomeSettings,
    pulse: number,
    beatMs: number,
    latenessMs: number,
    tick = 0
  ): boolean {
    const tab = this.state.tab;
    const bar = tab.grid?.[barAt(tab, tick)];
    const beatsPerBar = bar?.numerator ?? tab.beatsPerBar,
      beatUnit = bar?.denominator ?? tab.beatUnit;
    try {
      playMetronomePulse(
        settings,
        pulse,
        beatsPerBar,
        this.metronomeVoice,
        beatMs,
        latenessMs,
        `${beatsPerBar}/${beatUnit ?? 4}`
      );
      return true;
    } catch {
      this.fail();
      return false;
    }
  }
  private clickUntil(position: number, end: number): boolean {
    const settings = usePreferences.getState().metronome;
    const tab = this.state.tab;
    const at = Math.min(position, end - 1 / 1920);
    const bar = barAt(tab, at);
    const start = tab.grid ? barStart(tab, bar) : 0;
    const beat = beatAt(tab, at);
    const subdivision = metronomeDivision(settings);
    const pulseTicks = beat / subdivision;
    const offset = Math.floor((at - start) / pulseTicks + 1e-8);
    const measure = tab.grid?.[bar];
    const pulse =
      offset +
      (measure?.pickup
        ? (measure.numerator + 1 - measure.beats.length) * subdivision
        : 0);
    const tick = start + offset * pulseTicks;
    if (tick <= this.lastClickTick + 0.00001) return true;
    this.lastClickTick = tick;
    // Only the newest, still-timely pulse can sound after a stalled JS frame.
    if (
      !this.state.practice.metronome ||
      position - tick > MAX_LATENESS_MS * this.rate()
    )
      return true;
    return this.click(
      settings,
      pulse,
      (performedTick(tab, tick + beat) - performedTick(tab, tick)) /
        this.rate(),
      (performedTick(tab, position) - performedTick(tab, tick)) / this.rate(),
      tick
    );
  }
  private startCountIn(
    target: CountIn["target"],
    position: number,
    time = now()
  ) {
    this.prepareClick();
    const tab = this.state.tab;
    const bpm = target === "record" ? tab.tempo : this.state.practiceBpm;
    this.countInClock = {
      time,
      position,
      target,
      bars: this.state.practice.countInBars,
      beatMs: (beatAt(tab, position) * 60000) / (bpm * TAB_TICKS_PER_BEAT),
      beatsPerBar:
        tab.grid?.[barAt(tab, position)]?.numerator ?? tab.beatsPerBar,
      lastBeat: -1,
      lastClick: -1,
      unsubscribe: usePreferences.subscribe((next, previous) => {
        if (
          metronomeDivision(next.metronome) !==
          metronomeDivision(previous.metronome)
        )
          this.wakeCountIn();
      })
    };
    this.update({
      status: "countingIn",
      countIn: {
        target,
        bar: 1,
        beat: 1,
        bars: this.state.practice.countInBars
      },
      error: null
    });
    this.advanceCountIn();
  }
  private wakeCountIn() {
    if (!this.countInClock) return;
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = setTimeout(this.advanceCountIn, 1);
  }
  private advanceCountIn = () => {
    const count = this.countInClock;
    if (!this.active || this.state.status !== "countingIn" || !count) return;
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    const { beatMs, beatsPerBar } = count;
    const beats = count.bars * beatsPerBar;
    const timestamp = now();
    const elapsed = Math.max(0, timestamp - count.time);
    if (elapsed >= beats * beatMs) {
      count.unsubscribe();
      this.countInClock = undefined;
      // The count-in loop has its own phase. The score may start mid-bar or muted.
      stopMetronomeSounds(this.metronomeVoice);
      const expectedStart = count.time + beats * beatMs;
      // Normal timer jitter retains the beat phase. After a substantial stall,
      // start the requested passage now instead of silently skipping its entry.
      const start =
        timestamp - expectedStart > MAX_LATENESS_MS ? timestamp : expectedStart;
      if (count.target === "record") this.beginRecording(start);
      else this.startPlayback(count.position, start);
      return;
    }
    // A mix change during the count-in invalidates the opening samples.
    if (count.target === "play" && !this.preparedWindow && !this.warming)
      this.prepareAhead();
    const beat = Math.floor(elapsed / beatMs);
    if (beat > count.lastBeat) {
      count.lastBeat = beat;
      this.update({
        countIn: {
          target: count.target,
          bars: count.bars,
          bar: Math.floor(beat / beatsPerBar) + 1,
          beat: (beat % beatsPerBar) + 1
        }
      });
    }
    if (this.countInClock !== count) return;
    const settings = usePreferences.getState().metronome;
    const pulseMs = beatMs / metronomeDivision(settings);
    const pulse = Math.floor(elapsed / pulseMs);
    const at = pulse * pulseMs;
    if (at > count.lastClick + 0.001) {
      count.lastClick = at;
      if (
        elapsed - at <= MAX_LATENESS_MS &&
        !this.click(settings, pulse, beatMs, elapsed - at, count.position)
      )
        return;
    }
    // A synchronous subscriber may have already scheduled a mix refresh.
    if (this.timer !== undefined || this.countInClock !== count) return;
    const delay = Math.ceil(count.time + (pulse + 1) * pulseMs - now());
    this.timer = setTimeout(this.advanceCountIn, Math.max(1, delay));
  };
  private nextScoreBoundary() {
    const bounds = this.bounds();
    const repeat = this.nextRepeat(bounds);
    return repeat ? barStart(this.state.tab, repeat.endBar + 1) : bounds.end;
  }
  private primeScoreQueue(position: number) {
    if (!performanceAudio.scoreSchedulingSupported) return;
    // A React subscriber may render synchronously as soon as Playing/BPM
    // changes. Hand the reachable score window to audio before publishing.
    try {
      this.fillScoreQueue(position, this.nextScoreBoundary());
    } catch {
      this.fail();
    }
  }
  private startPlayback(position: number, time?: number) {
    if (this.state.practice.metronome) this.prepareClick();
    this.position = position;
    this.clock = {
      time: time ?? now(),
      tick: position,
      performed: this.performanceTick(position)
    };
    // Send the opening chord and its first release deadlines before React can
    // spend a frame laying out the playing controls or the first visible staff.
    const soundOpening = () => {
      const opening =
        time === undefined && performanceAudio.scoreSchedulingSupported;
      const at = opening ? position : this.currentPosition();
      if (!this.restoreHeld(at, position, opening)) return;
      const boundary = this.nextScoreBoundary();
      if (this.soundUntil(at, boundary, opening) && at < boundary)
        this.clickUntil(at, boundary);
    };
    if (this.waitingForSamples) {
      this.waitingForSamples = false;
      soundOpening();
    } else {
      this.update({ status: "playing", countIn: null }, soundOpening);
    }
    // Indexing and warming the rest of the score can follow the control update.
    if (this.state.status === "playing" && !this.waitingForSamples)
      this.advance();
  }
  private adoptNextPass(resumeAt?: number) {
    const next = this.upcoming.shift();
    if (next?.notes.size) {
      this.queued = next.notes;
      this.queuedUntil = next.until;
    } else {
      // A short loop may be entirely inside the output buffer. Its previous
      // gates end at the boundary, so refill without resetting the audio clock.
      if (resumeAt === undefined) return false;
      this.queued.clear();
      this.queuedUntil = resumeAt;
    }
    this.preparedWindow = undefined;
    return true;
  }
  private begin = async (
    position: number,
    countIn = false,
    continuePlayback = false,
    repeat?: { startBar: number; end: number }
  ) => {
    const pressed = this.pressController;
    this.pressController = undefined;
    const output = this.presentation;
    const pass = repeat && this.adoptNextPass();
    if (!pass) this.cancel();
    // Restart the note queue, but let the previous pass finish on the
    // presentation clock before moving the cursor to the repeat sign.
    if (output && repeat) {
      output.pending.push({
        time: this.timeAt(repeat.end),
        performed: this.performanceTick(repeat.end),
        rate: this.rate(),
        loop: { start: position, end: repeat.end, repeatBar: repeat.startBar }
      });
      this.presentation = output;
    }
    if (pass && repeat) {
      const time = this.timeAt(repeat.end);
      this.cursor = this.noteOffset(position);
      this.startPlayback(position, time);
      return;
    }
    const generation = this.generation;
    const controller = pressed ?? new AbortController();
    this.controller = controller;
    this.position = position;
    // Fractional attacks can be less than one tick apart.
    this.cursor = this.startCursor(position);
    this.ready.clear();
    if (continuePlayback) {
      // Keep the document mounted in playback mode while the clock waits.
      this.waitingForSamples = true;
      this.update({ tick: roundTabTick(position) });
    } else {
      this.update(
        {
          status: "preparing",
          tick: roundTabTick(position),
          error: null,
          countIn: null
        },
        undefined,
        !!pressed
      );
    }
    try {
      // A part enabled while loading needs its first samples before the
      // shared clock starts. Retain already prepared keys across mix changes.
      let mix: boolean[];
      do {
        mix = this.enabled;
        await this.prepare(controller.signal, generation, true);
        if (
          !this.active ||
          controller.signal.aborted ||
          generation !== this.generation
        )
          return;
      } while (mix !== this.enabled);
      for (let string = 0; string < 6; string++)
        performanceAudio.stopGuitarString(string);
      if (countIn && this.state.practice.countInBars > 0) {
        this.startCountIn("play", position);
      } else this.startPlayback(position);
    } catch {
      if (generation === this.generation && !controller.signal.aborted)
        this.fail();
    }
  };
  play = async () => {
    if (
      !this.active ||
      ["playing", "preparing", "countingIn"].includes(this.state.status)
    )
      return;
    if (this.state.status === "recording") this.stopRecording();
    if (
      this.state.tab.tracks?.some((track) => track.notes.length) &&
      !performanceAudio.multiTrackScoreSupported
    ) {
      this.update({ error: "TabTrackPlaybackUpdate" });
      return;
    }
    if (!tablatureHasEvents(this.state.tab)) {
      this.update({ error: "TabEmpty" });
      return;
    }
    const bounds = this.bounds();
    if (this.position < bounds.start || this.position >= bounds.end) {
      this.playedRepeats.clear();
      this.position = bounds.start;
      this.consumedTick = bounds.start - 1;
      this.lastClickTick = bounds.start - 1 / 960;
      this.completeLoop = true;
    }
    await this.begin(this.position, true);
  };
  private soundUntil(position: number, end: number, opening = false) {
    try {
      this.fillScoreQueue(position, end, undefined, undefined, opening);
    } catch {
      this.fail();
      return false;
    }
    const { notes } = this.score;
    // Discard missed events after a stalled JS frame instead of sounding a burst.
    const cutoff = position - MAX_LATENESS_MS * this.rate();
    if (this.cursor < notes.length && notes[this.cursor].tick < cutoff) {
      const next = this.noteOffset(Math.min(cutoff, end));
      if (next > this.cursor) {
        if (
          notes
            .slice(this.cursor, next)
            .some(
              (note) =>
                this.enabled[scorePartIndex(note.string)] &&
                !this.scheduled(note)
            )
        )
          this.completeLoop = false;
        this.cursor = next;
        this.consumedTick = notes[next - 1].tick;
      }
    }
    const latestDue = new Map<number, number>();
    for (let index = this.cursor; index < notes.length; index++) {
      const note = notes[index];
      if (note.tick > position || note.tick >= end) break;
      latestDue.set(note.string, note.tick);
    }
    const sounded: TabNote[] = [];
    const lateCount = this.late.size;
    for (const [slot, note] of this.late) {
      if (
        note.tick < cutoff ||
        latestDue.has(slot) ||
        Math.min(this.noteEnd(note), end) <= position
      ) {
        this.late.delete(slot);
        this.completeLoop = false;
      } else if (this.ready.has(this.keyFor(note))) {
        this.late.delete(slot);
        try {
          this.sound(note, position, end);
        } catch {
          this.fail();
          return false;
        }
        sounded.push(note);
      }
    }
    if (this.late.size && this.late.size < lateCount)
      this.preparedWindow = undefined;
    while (this.cursor < notes.length) {
      const first = notes[this.cursor];
      if (first.tick > position || first.tick >= end) break;
      const group: TabNote[] = [];
      while (
        this.cursor < notes.length &&
        notes[this.cursor].tick === first.tick
      ) {
        const note = notes[this.cursor++];
        if (this.enabled[scorePartIndex(note.string)]) group.push(note);
      }
      // Several overdue attacks cannot be performed at once on one physical
      // string. A note whose release has passed must also stay silent in a rest.
      const current = group.filter(
        (note) =>
          latestDue.get(note.string) === note.tick &&
          Math.min(this.noteEnd(note), end) > position
      );
      if (
        current.length !== group.length &&
        group.some((note) => !this.scheduled(note) && !current.includes(note))
      )
        this.completeLoop = false;
      if (!current.length) {
        this.consumedTick = first.tick;
        continue;
      }
      if (
        !performanceAudio.extendedScoreQueue &&
        current.some(
          (note) => !this.scheduled(note) && !this.ready.has(this.keyFor(note))
        ) &&
        // Restarting cannot make an oversized chord fit a legacy cache.
        new Set(
          [...this.heldNotes(first.tick), ...current].map((note) =>
            this.keyFor(note)
          )
        ).size <= this.sampleCapacity
      ) {
        if (sounded.length) this.showNotes(sounded);
        void this.begin(first.tick, false, true);
        return false;
      }
      try {
        for (const note of current) {
          if (!this.scheduled(note)) {
            if (!this.ready.has(this.keyFor(note))) {
              // One late sample must not cancel the mix or reset the clock.
              // Retry only while this attack is still current on its string.
              this.late.set(note.string, note);
              this.preparedWindow = undefined;
              continue;
            }
            this.sound(note, position, end);
          }
          sounded.push(note);
        }
      } catch {
        this.fail();
        return false;
      }
      this.consumedTick = first.tick;
    }
    if (sounded.length) this.showNotes(sounded);
    return true;
  }
  private nextRepeat(bounds: TabRange, scheduledBar?: number | "loop") {
    const { repeats } = this.state.tab;
    if (!repeats?.length) return;
    // Normalized repeat ranges are ordered and never overlap.
    let first = 0;
    let end = repeats.length;
    while (first < end) {
      const middle = (first + end) >>> 1;
      const { startBar, endBar } = repeats[middle];
      if (
        barStart(this.state.tab, startBar) < bounds.start ||
        (scheduledBar !== "loop" &&
          barStart(this.state.tab, endBar + 1) <= this.clock.tick)
      ) {
        first = middle + 1;
      } else end = middle;
    }
    for (let index = first; index < repeats.length; index++) {
      const repeat = repeats[index];
      if (barStart(this.state.tab, repeat.endBar + 1) > bounds.end) return;
      if (
        scheduledBar === "loop" ||
        (this.playedRepeats.get(repeat.startBar) ?? 0) +
          Number(scheduledBar === repeat.startBar) <
          (repeat.passes ?? 2) - 1
      )
        return repeat;
    }
  }
  private consumeRepeat(startBar: number) {
    const start = barStart(this.state.tab, startBar);
    this.playedRepeats.set(
      startBar,
      (this.playedRepeats.get(startBar) ?? 0) + 1
    );
    this.consumedTick = start - 1;
    this.lastClickTick = start - 1 / 960;
    return start;
  }
  private advancePresentation(time = now()) {
    if (!this.presentation) return;
    const { pending, delayMs } = this.presentation;
    let progressChanged = false;
    while (pending.length && pending[0].time <= time - delayMs) {
      const change = pending.shift();
      if (change?.progress) progressChanged = true;
      const loop = change?.loop;
      if (loop) this.presentation.floor = loop.start;
    }
    this.presentation.tick = roundTabTick(this.visualTick(time));
    if (progressChanged) this.refreshControls();
  }
  private nextLoopTempo(completedLoops: number) {
    const { trainer } = this.state.practice;
    return trainer.enabled
      ? Math.min(
          trainer.targetBpm,
          trainer.startBpm +
            Math.floor(completedLoops / trainer.repeats) * trainer.stepBpm
        )
      : this.state.practiceBpm;
  }
  private advance = () => {
    if (
      !this.active ||
      this.state.status !== "playing" ||
      this.waitingForSamples
    )
      return;
    const bounds = this.bounds();
    let position = this.currentPosition();
    let repeat = this.nextRepeat(bounds);
    let boundary = repeat
      ? barStart(this.state.tab, repeat.endBar + 1)
      : bounds.end;
    if (!this.soundUntil(position, boundary)) return;
    const { practice, loop } = this.state;
    const countIn = practice.countInBetweenLoops && practice.countInBars > 0;
    if (repeat && position >= boundary) {
      void this.begin(
        this.consumeRepeat(repeat.startBar),
        false,
        !!this.presentation,
        {
          startBar: repeat.startBar,
          end: boundary
        }
      );
      return;
    }
    // At a loop boundary only the new downbeat may sound. A late old beat
    // would otherwise land beside it in fast eighth-note meters.
    if (position < bounds.end && !this.clickUntil(position, bounds.end)) return;
    if (position >= bounds.end) {
      if (!this.state.loop || countIn) {
        this.position = bounds.end;
        // Note gates end on the mixer clock. Keep the playhead moving until
        // the last buffered beat is audible before stopping or counting in.
        if (this.presentation) {
          const time = now();
          // A short loop can still have earlier passes in the output buffer.
          // Consume their boundaries before looking up the final end time.
          this.advancePresentation(time);
          const endTime = this.timeAt(bounds.end, this.presentation);
          if (endTime > time) {
            this.timer = setTimeout(this.advance, this.cursorDelay(endTime));
            this.update({ tick: bounds.end });
            return;
          }
        }
      }
      if (!this.state.loop) {
        this.cancel();
        this.update({ status: "idle", tick: bounds.end, countIn: null });
        return;
      }
      const completedLoops =
        this.state.completedLoops + (this.completeLoop ? 1 : 0);
      const nextBpm = this.nextLoopTempo(completedLoops);
      const boundaryTime = this.timeAt(bounds.end);
      const output = this.presentation;
      const rate = this.rate();
      const progress = output && {
        completedLoops: this.state.completedLoops,
        trainerBpm: this.trainerBpm,
        completeLoop: this.completeLoop
      };
      this.completeLoop = true;
      const priorRepeats =
        output && this.state.tab.repeats?.length
          ? this.playedRepeats
          : undefined;
      if (priorRepeats) this.playedRepeats = new Map();
      else this.playedRepeats.clear();
      if (practice.trainer.enabled) this.trainerBpm = nextBpm;
      this.cursor = this.noteOffset(bounds.start);
      this.consumedTick = bounds.start - 1;
      this.lastClickTick = bounds.start - 1 / 960;
      const continuous =
        !countIn &&
        output &&
        performanceAudio.extendedScoreQueue &&
        this.scoreSession &&
        !this.gates.size &&
        !this.late.size;
      if (!this.adoptNextPass(continuous ? this.cursor : undefined))
        this.cancelScoreQueue();
      // Only JS-owned gates still need to be stopped here. This includes
      // additional guitar tracks, whose release timers may have missed the loop.
      for (const string of this.gates.keys())
        performanceAudio.stopGuitarString(string);
      this.clearGates();
      // A loop subscriber can pause or replace the tab synchronously.
      const generation = this.generation;
      if (countIn) {
        this.position = bounds.start;
        this.update({ completedLoops, tick: bounds.start });
        if (generation !== this.generation) return;
        // Prepare the next window before counting, just as on initial play.
        // Slow sample loading must never create a gap after the count-in.
        void this.begin(bounds.start, true);
        return;
      }
      const time = now();
      const start = this.performanceTick(bounds.start);
      if (output) {
        output.pending.push({
          time: boundaryTime,
          performed: this.performanceTick(bounds.end),
          rate,
          loop: bounds,
          priorRepeats,
          progress
        });
        this.presentation = output;
      }
      const nextRate = this.rate(nextBpm);
      const performed =
        start +
        ((Math.max(0, time - boundaryTime) * nextRate) %
          (this.performanceTick(bounds.end) - start));
      position = this.scoreTick(performed);
      this.clock = { time, tick: position, performed };
      this.position = position;
      // A subscriber can rebuild the queue and install its own timer.
      const revision = this.queueRevision;
      this.update({ completedLoops, tick: roundTabTick(position) }, () =>
        this.advancePresentation(time)
      );
      if (generation !== this.generation || revision !== this.queueRevision)
        return;
      if (!this.restoreHeld(position, bounds.start)) return;
      repeat = this.nextRepeat(bounds);
      boundary = repeat
        ? barStart(this.state.tab, repeat.endBar + 1)
        : bounds.end;
      if (!this.soundUntil(position, boundary)) return;
      if (!this.clickUntil(position, bounds.end)) return;
    }
    // A buffered mixer can already have rendered silence by the time JS
    // reaches the loop end. Queue the next pass while its downbeat is ahead
    // of the output buffer. A live native session always needs the next
    // pass, even when the display is still presenting an earlier pass.
    // A retained visual clock alone can belong to a previous session.
    const bufferedLoop =
      loop &&
      !countIn &&
      (this.presentationListener ||
        (this.presentation &&
          !this.pendingProgress() &&
          this.timeAt(boundary) - now() > this.presentation.delayMs));
    if (
      (repeat || bufferedLoop) &&
      position < boundary &&
      performanceAudio.extendedScoreQueue &&
      this.scoreSession &&
      !this.gates.size &&
      !this.late.size &&
      this.timeAt(boundary) <= now() + scoreLookahead() &&
      Math.max(this.cursor, this.queuedUntil) >= this.noteOffset(boundary)
    ) {
      const start = repeat
        ? barStart(this.state.tab, repeat.startBar)
        : bounds.start;
      const following = this.nextRepeat(bounds, repeat?.startBar ?? "loop");
      const end = following
        ? barStart(this.state.tab, following.endBar + 1)
        : bounds.end;
      const performed = this.performanceTick(start);
      const endOffset = this.noteOffset(end);
      let time = this.timeAt(boundary);
      // A short loop can fit several times inside one device buffer. Cover
      // the next wake-up without planning across written repeat decisions.
      const horizon =
        now() +
        Math.min(
          scoreLookahead(),
          (this.presentation?.delayMs ?? STARTUP_LOOKAHEAD_MS) +
            CURSOR_INTERVAL_MS
        );
      try {
        for (let pass = 0; pass === 0 || time <= horizon; pass++) {
          const rate = this.rate(
            repeat
              ? this.state.practiceBpm
              : this.nextLoopTempo(
                  this.state.completedLoops + Number(this.completeLoop) + pass
                )
          );
          const clock = { time, performed, rate, pass };
          const staged = (this.upcoming[pass] ??= {
            notes: new Map(),
            until: this.noteOffset(start),
            loop: { start, end: boundary },
            clock,
            stop: end
          });
          if (staged.until < endOffset)
            this.fillScoreQueue(start, end, undefined, clock);
          if (
            repeat ||
            following ||
            !this.presentationListener ||
            !staged.notes.size ||
            staged.until < endOffset
          )
            break;
          time = this.timeAt(end, undefined, clock);
        }
      } catch {
        this.fail();
        return;
      }
    }
    this.position = position;
    const tick = roundTabTick(position);
    const previous = this.getPosition();
    this.advancePresentation();
    // Publish the tick with its timer already installed. A subscriber may
    // synchronously pause or change tempo and must be able to cancel it.
    const schedule = () => this.scheduleAdvance(boundary);
    if (tick !== this.state.tick || previous !== this.getPosition())
      this.update({ tick }, schedule);
    else schedule();
    this.prepareAhead();
  };
  private prepareAhead() {
    const controller = this.controller;
    const generation = this.generation;
    if (controller)
      void this.prepare(controller.signal, generation)?.catch(() => {
        if (generation === this.generation && !controller.signal.aborted)
          this.fail();
      });
  }

  startRecording = (track = 0) => {
    if (!this.active) return;
    if (
      this.state.status === "recording" ||
      (this.state.status === "countingIn" &&
        this.state.countIn?.target === "record")
    )
      return;
    this.recordTrackIndex =
      Number.isInteger(track) && track >= 0
        ? Math.min(track, this.state.tab.tracks?.length ?? 0)
        : 0;
    if (tablatureTrack(this.state.tab, this.recordTrackIndex).instrument)
      return;
    this.cancel();
    if (this.state.practice.countInBars > 0) {
      // Do not replace the document or touch history while the user counts in.
      this.startCountIn("record", 0);
      return;
    }
    this.beginRecording();
  };
  private beginRecording(start?: number) {
    if (this.state.practice.metronome) this.prepareClick();
    this.releasePlaybackData();
    this.recordOriginal = this.state.tab;
    this.recordStart =
      start ?? (this.state.practice.metronome ? now() : undefined);
    this.position = 0;
    this.consumedTick = -1;
    this.lastClickTick = -1;
    this.trainerBpm = this.state.practice.trainer.startBpm;
    this.completeLoop = true;
    this.update({
      tab: this.state.tab.tracks?.length
        ? replaceTablatureTrack(this.state.tab, this.recordTrackIndex, {
            ...emptyTablature(
              this.state.tab.tempo,
              this.state.tab.beatsPerBar,
              this.state.tab.beatUnit
            ),
            barCount: this.state.tab.barCount,
            repeats: this.state.tab.repeats
          })
        : emptyTablature(
            this.state.tab.tempo,
            this.state.tab.beatsPerBar,
            this.state.tab.beatUnit
          ),
      range: null,
      tick: 0,
      status: "recording",
      error: null,
      countIn: null,
      completedLoops: 0
    });
    if (this.recordStart !== undefined) this.recordProgress();
  }
  private scheduleRecording(start: number) {
    const rate = this.rate();
    const timestamp = now();
    // At slow tempos an integer cursor cannot move every 25 ms. Target
    // its next tick on the recording clock without delaying subdivisions.
    const cursor =
      rate < 1 / 25
        ? start + (Math.floor(this.position) + 1) / rate
        : timestamp + 25;
    const pulse = start + this.nextPulseTick(this.position) / rate;
    this.timer = setTimeout(
      this.recordProgress,
      Math.max(1, Math.ceil(Math.min(cursor, pulse) - timestamp))
    );
  }
  private recordProgress = () => {
    if (this.state.status !== "recording" || this.recordStart === undefined)
      return;
    const { tempo } = this.state.tab;
    const barTicks = tabBarTicks(this.state.tab);
    const capacity = TAB_MAX_BARS * barTicks;
    this.position =
      ((now() - this.recordStart) * tempo * TAB_TICKS_PER_BEAT) / 60000;
    if (this.position >= capacity) {
      this.stopRecording();
      this.update({ error: "TabRecordingLimit" });
      return;
    }
    if (!this.clickUntil(this.position, capacity)) return;
    const barCount = Math.max(
      this.state.tab.barCount ?? 1,
      Math.ceil(this.position / barTicks)
    );
    // Install the timer before notifying listeners so a synchronous stop
    // can cancel it, even if the next take starts immediately.
    this.scheduleRecording(this.recordStart);
    const tick = Math.floor(this.position);
    if (tick === this.state.tick && barCount === this.state.tab.barCount)
      return;
    this.update({
      ...(barCount !== this.state.tab.barCount
        ? { tab: { ...this.state.tab, barCount } }
        : {}),
      tick
    });
  };
  capture = (notes: Array<{ string: number; fret: number }>) => {
    if (!this.active || this.state.status !== "recording") return;
    const timestamp = now();
    const valid = notes.filter(
      (note) =>
        Number.isInteger(note.string) &&
        note.string >= 0 &&
        note.string < 6 &&
        Number.isInteger(note.fret) &&
        note.fret >= 0 &&
        note.fret <= 24
    );
    if (!valid.length) return;
    if (this.recordStart === undefined) {
      this.recordStart = timestamp;
      this.scheduleRecording(timestamp);
    }
    const score = this.state.tab;
    const tab = score.tracks?.length
      ? tablatureTrack(score, this.recordTrackIndex)
      : score;
    const elapsed =
      ((timestamp - this.recordStart) * tab.tempo * TAB_TICKS_PER_BEAT) / 60000;
    const tick = Math.round(elapsed);
    const capacity = TAB_MAX_BARS * tabBarTicks(tab);
    if (tick >= capacity) {
      this.stopRecording();
      this.update({ error: "TabRecordingLimit" });
      return;
    }
    const offset = tabEventOffset(tab.notes, tick);
    const simultaneous = new Map<number, TabNote>();
    for (let index = offset; index < tab.notes.length; index++)
      simultaneous.set(tab.notes[index].string, tab.notes[index]);
    const recorded = tab.notes.slice(0, offset);
    const attackedStrings = new Set(valid.map((note) => note.string));
    // Live capture creates notes of at most one quarter. Earlier releases
    // cannot overlap the new attack, even in a long recording.
    for (let index = recorded.length - 1; index >= 0; index--) {
      const note = recorded[index];
      if (note.tick + TAB_TICKS_PER_BEAT <= tick) break;
      if (
        attackedStrings.has(note.string) &&
        note.tick + tabNoteDuration(note) > tick
      )
        recorded[index] = { ...note, duration: tick - note.tick };
    }
    valid.forEach((note) =>
      simultaneous.set(note.string, {
        ...note,
        tick,
        duration: Math.min(TAB_TICKS_PER_BEAT, capacity - tick)
      })
    );
    recorded.push(
      ...[...simultaneous.values()].sort((a, b) => a.string - b.string)
    );
    if (recorded.length > TAB_MAX_NOTES) {
      this.stopRecording();
      this.update({ error: "TabRecordingLimit" });
      return;
    }
    this.position = elapsed;
    const recordedTab = {
      ...tab,
      notes: recorded,
      barCount: Math.max(
        tab.barCount ?? 1,
        Math.ceil(
          Math.min(capacity, tick + TAB_TICKS_PER_BEAT) / tabBarTicks(tab)
        )
      )
    };
    this.update({
      tab: score.tracks?.length
        ? replaceTablatureTrack(score, this.recordTrackIndex, recordedTab)
        : recordedTab,
      tick: Math.floor(elapsed)
    });
  };
  stopRecording = () => {
    if (
      this.state.status === "countingIn" &&
      this.state.countIn?.target === "record"
    ) {
      this.pause();
      return;
    }
    if (this.state.status !== "recording") return;
    const elapsed =
      this.recordStart === undefined
        ? 0
        : ((now() - this.recordStart) *
            this.state.tab.tempo *
            TAB_TICKS_PER_BEAT) /
          60000;
    const tab = {
      ...this.state.tab,
      barCount: Math.max(
        this.state.tab.barCount ?? 1,
        Math.min(TAB_MAX_BARS, Math.ceil(elapsed / tabBarTicks(this.state.tab)))
      )
    };
    if (this.recordOriginal && !sameTablature(this.recordOriginal, tab))
      this.remember(this.recordOriginal);
    this.cancel();
    this.recordOriginal = undefined;
    this.recordStart = undefined;
    this.position = 0;
    this.consumedTick = -1;
    this.lastClickTick = -1;
    this.trainerBpm = this.state.practice.trainer.startBpm;
    this.completeLoop = true;
    this.update({
      tab,
      status: "idle",
      tick: 0,
      countIn: null,
      canUndo: this.undoStack.length > 0,
      canRedo: this.redoStack.length > 0
    });
  };
}

export interface PositionSource {
  getQueuedLoop?: (rowEnd: number) => TabRange | undefined;
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => number;
  getPlaybackPosition?: () => number;
  getPlaybackMotion?: (end: number) =>
    | (CursorMotion & {
        clock: object;
        continuation?: CursorMotion & { start: number };
      })
    | undefined;
}

const noPositionSubscription = () => () => {};

/** Only mounted score surfaces subscribe to the high-frequency playhead. */
export function useTablaturePosition(transport: {
  tick: number;
  positionSource?: PositionSource;
}): number;
export function useTablaturePosition<T extends number | string>(
  transport: { tick: number; positionSource?: PositionSource },
  select: (tick: number) => T
): T;
export function useTablaturePosition(
  transport: { tick: number; positionSource?: PositionSource },
  select?: (tick: number) => number | string
) {
  const read = () => {
    const tick = transport.positionSource?.getSnapshot() ?? transport.tick;
    return select ? select(tick) : tick;
  };
  return useSyncExternalStore(
    transport.positionSource?.subscribe ?? noPositionSubscription,
    read,
    read
  );
}

export function useTablature(
  active: boolean,
  onNotes: (notes: TabNote[]) => void,
  observePosition = true
) {
  const listener = useRef(onNotes);
  listener.current = onNotes;
  const [transport] = useState(
    () => new TablatureTransport((notes) => listener.current(notes))
  );
  const snapshot = useSyncExternalStore(
    transport.subscribe,
    observePosition ? transport.getSnapshot : transport.getControlsSnapshot,
    observePosition ? transport.getSnapshot : transport.getControlsSnapshot
  );
  useEffect(() => {
    if (!active) return;
    const state = AppState.currentState;
    transport.setActive(state !== "background" && state !== "inactive");
    const subscription = AppState.addEventListener("change", (next) =>
      transport.setActive(next === "active")
    );
    return () => {
      subscription.remove();
      transport.setActive(false);
    };
  }, [active, transport]);
  const [positionSource] = useState<{ positionSource?: PositionSource }>(
    () => ({
      positionSource: {
        subscribe: transport.subscribe,
        getSnapshot: transport.getPosition,
        getQueuedLoop: transport.getQueuedLoop,
        getPlaybackMotion: transport.getPlaybackMotion,
        getPlaybackPosition: transport.getPlaybackPosition
      }
    })
  );
  return {
    ...snapshot,
    commitEditorTab: transport.commitEditorTab,
    ...positionSource,
    toggleTrackMix: transport.toggleTrackMix,
    setTab: transport.setTab,
    replaceTab: transport.replaceTab,
    loadEditorTab: transport.loadEditorTab,
    undo: transport.undo,
    redo: transport.redo,
    play: transport.play,
    primePlay: transport.primePlay,
    releasePlayPress: transport.releasePlayPress,
    pause: transport.pause,
    rewind: transport.rewind,
    startRecording: transport.startRecording,
    stopRecording: transport.stopRecording,
    capture: transport.capture,
    setSpeed: transport.setSpeed,
    setPlaybackTempo: transport.setPlaybackTempo,
    setLoop: transport.setLoop,
    setRange: transport.setRange,
    setPractice: transport.setPractice,
    seek: transport.seek
  };
}
