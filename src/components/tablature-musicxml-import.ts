import { DomHandler, DomUtils, Parser } from "htmlparser2";
import {
  backgroundTurn,
  finishParser,
  finishParserAsync,
  type ParserWork
} from "./cooperative-work";
import type { Element } from "domhandler";
import { songFieldLimits } from "../@interfaces";
import { drumPosition, TAB_DRUMS } from "./tablature-drums";
import {
  continuesTie,
  isTabRightFinger,
  normalizeTablature,
  roundTabTick,
  TAB_DEFAULT_TEMPO,
  TAB_MAX_BARS,
  TAB_MAX_NOTES,
  TAB_TICKS_PER_BEAT,
  BASS_TUNING,
  TAB_TUNING,
  type Tablature,
  type TabNote,
  type TabTechnique,
  type TabRest
} from "./tablature";
import { readGrid } from "./score-grid";
import { readTabSnapshot } from "./tablature-xml-snapshot";

type Xml = Pick<Element, "children" | "attribs">;
type Meter = { numerator: number; denominator: 2 | 4 | 8 };
type Measure = Meter & { tick: number; length: number };
type Event = TabRest & { element: Element; transpose: number };
type Position = Pick<TabNote, "string" | "fret">;
type VoiceNote = {
  note: Omit<TabNote, keyof Position> & TabRest;
  midi: number;
  position?: Position;
  tiedFrom: boolean;
};
const invalid = (): never => {
  throw new Error("TabXmlInvalid");
};
const localName = (tag: string) => tag.slice(tag.lastIndexOf(":") + 1);
const name = (node: Element) => localName(node.name);
function children(node: Xml | undefined, tag?: string) {
  const result: Element[] = [];
  if (node)
    for (const el of node.children)
      if (DomUtils.isTag(el) && (!tag || name(el) === tag)) result.push(el);
  return result;
}
function child(node: Xml | undefined, tag: string) {
  if (node)
    for (const el of node.children)
      if (DomUtils.isTag(el) && name(el) === tag) return el;
}
const text = (node: Element | undefined) =>
  node ? DomUtils.textContent(node).trim() : "";
const number = (node: Element | undefined) =>
  node ? Number(text(node) || NaN) : NaN;
const tupletUnits: Record<string, number> = {
  whole: 1,
  half: 2,
  quarter: 4,
  eighth: 8,
  "16th": 16,
  "32nd": 32,
  "64th": 64
};
const beatUnits: Record<string, number> = {
  ...tupletUnits,
  maxima: 1 / 8,
  long: 1 / 4,
  breve: 1 / 2,
  "128th": 128,
  "256th": 256,
  "512th": 512,
  "1024th": 1024
};

function metronomeTempo(marking: Element | undefined) {
  if (!marking) return NaN;
  const unit = beatUnits[text(child(marking, "beat-unit"))];
  const dots = children(marking, "beat-unit-dot").length;
  // Each successive dot adds half the duration of the preceding addition.
  return number(child(marking, "per-minute")) * (4 / unit) * (2 - 2 ** -dots);
}

const inRange = (value: number, min: number, max: number) =>
  Number.isInteger(value) && value >= min && value <= max;
const steps: Record<string, number> = {
  C: 0,
  D: 2,
  E: 4,
  F: 5,
  G: 7,
  A: 9,
  B: 11
};
const pitch = (node: Element | undefined, prefix = "") =>
  (number(child(node, `${prefix}octave`)) + 1) * 12 +
  steps[text(child(node, `${prefix}step`))] +
  (child(node, `${prefix}alter`) ? number(child(node, `${prefix}alter`)) : 0);
const staffNumber = (node: Element) => node.attribs.number || "1";
const technical = (note: Element) =>
  child(child(note, "notations"), "technical");
const noteStaff = (note: Element) => text(child(note, "staff")) || "1";
const harmonyKinds: Record<string, string> = {
  major: "",
  minor: "m",
  dominant: "7",
  "major-seventh": "maj7",
  "minor-seventh": "m7",
  diminished: "dim",
  augmented: "aug",
  "half-diminished": "m7b5",
  "diminished-seventh": "dim7",
  "suspended-second": "sus2",
  "suspended-fourth": "sus4",
  power: "5"
};

function harmonyName(node: Element) {
  const pitchName = (tag: "root" | "bass") => {
    const entry = child(node, tag);
    const step = text(child(entry, `${tag}-step`));
    const alter = number(child(entry, `${tag}-alter`)) || 0;
    return /^[A-G]$/.test(step) && inRange(alter, -2, 2)
      ? step + (alter < 0 ? "b".repeat(-alter) : "#".repeat(alter))
      : "";
  };
  const root = pitchName("root");
  const bass = pitchName("bass");
  const kind = child(node, "kind");
  const suffix = harmonyKinds[text(kind)] ?? kind?.attribs.text;
  return root && suffix !== undefined
    ? root + suffix + (bass ? `/${bass}` : "")
    : "";
}

function partMeasures(root: Element) {
  if (name(root) === "score-partwise")
    return children(root, "part").map((part) => ({
      id: part.attribs.id,
      bars: children(part, "measure") as Xml[]
    }));
  if (name(root) !== "score-timewise") return invalid();
  const bars = children(root, "measure");
  const content = bars.map(
    (bar) =>
      new Map(
        children(bar, "part").map((part) => [part.attribs.id, part.children])
      )
  );
  return [...new Set(content.flatMap((parts) => [...parts.keys()]))].map(
    (id) => ({
      id,
      bars: bars.map((bar, index) => ({
        attribs: bar.attribs,
        children: content[index].get(id) ?? []
      }))
    })
  );
}

// Alternate General MIDI keys for instruments represented by the editor.
const tomKeys = new Set([41, 43, 45, 47, 48, 50]);
const drumAliases = new Map([
  [35, 36], // acoustic bass drum
  [40, 38], // electric snare
  [44, 42], // pedal hi-hat
  [52, 49], // china
  [55, 49], // splash
  [57, 49], // crash 2
  [53, 51], // ride bell
  [59, 51] // ride 2
]);

function* readPart(
  bars: Xml[],
  info: Element | undefined,
  drumOffset: number,
  reference?: Measure[]
) {
  if (!bars.length || bars.length > TAB_MAX_BARS) return invalid();
  const attributes = bars.flatMap((bar) => children(bar, "attributes"));
  const clefs = attributes.flatMap((row) => children(row, "clef"));
  const tabStaff = clefs.find(
    (clef) => text(child(clef, "sign")).toUpperCase() === "TAB"
  );
  let staff = tabStaff ? staffNumber(tabStaff) : "1";
  if (!tabStaff) {
    for (const bar of bars) {
      yield;
      const preferred = children(bar, "note").find((note) =>
        child(technical(note), "string")
      );
      if (preferred) {
        staff = noteStaff(preferred);
        break;
      }
    }
  }
  const program = Number(
    text(child(child(info, "midi-instrument"), "midi-program"))
  );
  let tuning: number[] = [
    ...(program >= 33 && program <= 40 ? BASS_TUNING : TAB_TUNING)
  ];
  let capo = 0;
  for (const row of attributes.flatMap((item) =>
    children(item, "staff-details")
  )) {
    if (staffNumber(row) !== staff) continue;
    const lines = child(row, "staff-lines");
    if (lines && tabStaff) {
      if (number(lines) === 4) tuning = [...BASS_TUNING];
      else if (number(lines) === 6) tuning = [...TAB_TUNING];
      else return invalid();
    }
    for (const entry of children(row, "staff-tuning")) {
      const line = Number(entry.attribs.line);
      const midi = pitch(entry, "tuning-");
      if (!inRange(line, 1, tuning.length) || !inRange(midi, 24, 88))
        return invalid();
      tuning[line - 1] = midi;
    }
    if (child(row, "capo")) capo = number(child(row, "capo"));
    break;
  }
  if (!inRange(capo, 0, 12)) return invalid();
  const soundingTuning = tuning.map((midi) => midi + capo);
  const instrumentNames = new Map(
    children(info, "score-instrument").map((entry) => [
      entry.attribs.id,
      text(child(entry, "instrument-name"))
    ])
  );
  const midiDrums = new Map(
    children(info, "midi-instrument").map((entry) => [
      entry.attribs.id,
      number(child(entry, "midi-unpitched")) - drumOffset
    ])
  );
  const measures: Measure[] = [];
  const events: Event[] = [];
  const tempos = new Map<number, number>();
  const chords = new Map<number, string>();
  const repeats: NonNullable<Tablature["repeats"]> = [];
  let repeatStart: number | undefined;
  let tick = 0,
    divisions = 1,
    transpose = 0;
  let meter: Meter = { numerator: 4, denominator: 4 };
  let keySignature: Tablature["keySignature"];
  for (const [index, bar] of bars.entries()) {
    yield;
    let cursor = 0,
      chordTime = 0,
      attack = 0,
      end = 0;
    if (reference?.[index]) {
      const { numerator, denominator } = reference[index];
      meter = { numerator, denominator };
    }
    for (const node of children(bar)) {
      switch (name(node)) {
        case "attributes": {
          if (child(node, "divisions"))
            divisions = number(child(node, "divisions"));
          if (!inRange(divisions, 1, 1_000_000_000)) return invalid();
          const time = child(node, "time");
          if (time) {
            const denominator = number(child(time, "beat-type"));
            const numerator = number(child(time, "beats"));
            if (
              !inRange(numerator, 1, 32) ||
              (denominator !== 2 && denominator !== 4 && denominator !== 8)
            )
              return invalid();
            meter = { numerator, denominator };
          }
          const transposition = children(node, "transpose").find(
            (entry) => !entry.attribs.number || staffNumber(entry) === staff
          );
          if (transposition) {
            transpose =
              (number(child(transposition, "chromatic")) || 0) +
              12 * (number(child(transposition, "octave-change")) || 0);
          } else {
            const clef = children(node, "clef").find(
              (entry) => staffNumber(entry) === staff
            );
            if (clef)
              transpose = 12 * (number(child(clef, "clef-octave-change")) || 0);
          }
          const key = child(node, "key");
          const fifths = number(child(key, "fifths"));
          if (!index && inRange(fifths, -7, 7))
            keySignature = {
              fifths,
              mode: text(child(key, "mode")) === "minor" ? "minor" : "major"
            };
          break;
        }
        case "sound":
        case "direction":
        case "harmony": {
          const sound = name(node) === "sound" ? node : child(node, "sound");
          const directions = children(node, "direction-type").flatMap((entry) =>
            children(entry)
          );
          const marking = directions.find(
            (entry) => name(entry) === "metronome"
          );
          const tempo = Number(sound?.attribs.tempo) || metronomeTempo(marking);
          const offset = child(node, "offset");
          const position = (value?: Element) =>
            roundTabTick(
              tick +
                cursor +
                ((number(value) || 0) * TAB_TICKS_PER_BEAT) / divisions
            );
          if (tempo >= 30 && tempo <= 300) {
            // A sound's own offset overrides the direction's visual offset.
            const playback =
              child(sound, "offset") ??
              (offset?.attribs.sound === "yes" ? offset : undefined);
            tempos.set(Math.max(0, position(playback)), tempo);
          }
          const at = position(offset);
          const symbols =
            name(node) === "harmony"
              ? [harmonyName(node)]
              : directions.filter((entry) => name(entry) === "words").map(text);
          const chord = symbols.find(
            (symbol) =>
              symbol.length <= 40 &&
              /^[A-G][#♯b♭]?(?:m|maj|min|dim|aug|sus|add|\d|[+#♯b♭()])*(?:\/[A-G][#♯b♭]?)?$/i.test(
                symbol
              )
          );
          if (chord && at >= 0) chords.set(at, chord);
          break;
        }
        case "barline": {
          const repeat = child(node, "repeat");
          if (repeat?.attribs.direction === "forward") repeatStart = index;
          if (repeat?.attribs.direction === "backward") {
            const passes = Number(repeat.attribs.times ?? 2);
            repeats.push({
              startBar: repeatStart ?? (repeats.at(-1)?.endBar ?? -1) + 1,
              endBar: index,
              ...(inRange(passes, 3, 8) ? { passes } : {})
            });
            repeatStart = undefined;
          }
          break;
        }
        case "forward":
        case "backup":
        case "note": {
          if (child(node, "grace")) break;
          const kind = name(node);
          const duration =
            (number(child(node, "duration")) * TAB_TICKS_PER_BEAT) / divisions;
          if (!(duration > 0 && duration <= 3072)) return invalid();
          if (kind !== "note") {
            // GP6 sometimes counts every simultaneous chord tone when
            // rewinding to voice two. Only repair that exact overrun.
            if (
              kind === "backup" &&
              duration > cursor &&
              cursor > 0 &&
              chordTime > 0 &&
              Math.abs(duration - cursor - chordTime) < 1 / 1920
            )
              cursor = 0;
            else cursor += duration * (kind === "backup" ? -1 : 1);
            if (kind === "backup") chordTime = 0;
            if (cursor < -1 / 1920) return invalid();
            if (Math.abs(cursor) < 1 / 1920) cursor = 0;
            end = Math.max(end, cursor);
            break;
          }
          if (!child(node, "chord")) {
            attack = cursor;
            cursor += duration;
          } else chordTime += duration;
          const release = roundTabTick(attack + duration);
          end = Math.max(end, release);
          if (noteStaff(node) === staff)
            events.push({
              tick: roundTabTick(tick + attack),
              duration: roundTabTick(release - roundTabTick(attack)),
              element: node,
              transpose
            });
          if (events.length > TAB_MAX_NOTES) return invalid();
          break;
        }
      }
    }
    const full = (meter.numerator * 96) / meter.denominator;
    const implicit =
      bar.attribs.implicit === "yes" ||
      (index === 0 && bar.attribs.number === "0");
    const length = implicit && end > 0 && end < full ? end : full;
    const common = reference?.[index];
    if (
      end > full + 1 / 960 ||
      (common &&
        (common.numerator !== meter.numerator ||
          common.denominator !== meter.denominator ||
          end > common.length + 1 / 960))
    )
      return invalid();
    const sharedLength = common?.length ?? length;
    measures.push({ ...meter, tick, length: sharedLength });
    tick = roundTabTick(tick + sharedLength);
  }

  const percussion = events.some(
    ({ element }) => !!child(element, "unpitched")
  );
  const notes: VoiceNote[] = [];
  const rests: TabRest[] = [];
  const toms: VoiceNote[] = [];
  const drumRows = new Map<number, Set<number>>();
  let processed = 0;
  for (const { tick, duration, element, transpose } of events) {
    if (++processed % 64 === 0) yield;
    if (child(element, "rest")) {
      rests.push({ tick, duration });
      continue;
    }
    const tech = technical(element);
    let midi = pitch(child(element, "pitch")) + transpose;
    const string = number(child(tech, "string"));
    const fret = number(child(tech, "fret"));
    let position: Position | undefined;
    let tom = false;
    if (percussion) {
      const id = child(element, "instrument")?.attribs.id;
      const sample = instrumentNames.get(id ?? "");
      const named = TAB_DRUMS.findIndex((drum) => drum.sample === sample);
      midi = midiDrums.get(id ?? "") ?? NaN;
      // Some writers use raw MIDI keys even without a GP6 software tag.
      tom =
        named < 0 &&
        (tomKeys.has(midi) || /^(floor|low|mid|high)Tom$/i.test(sample ?? ""));
      const key = drumAliases.get(midi) ?? midi;
      const lane =
        named < 0 ? TAB_DRUMS.findIndex((drum) => drum.midi === key) : named;
      if (!tom) {
        if (lane < 0) return invalid();
        position = drumPosition(lane);
        const used = drumRows.get(tick) ?? new Set<number>();
        used.add(position.string);
        drumRows.set(tick, used);
      }
    } else if (child(tech, "string") || child(tech, "fret")) {
      if (!inRange(string, 1, tuning.length) || !inRange(fret, 0, 24))
        return invalid();
      position = { string: tuning.length - string, fret };
      midi = soundingTuning[position.string] + fret;
    } else if (!inRange(midi, 0, 127)) return invalid();
    const notations = child(element, "notations");
    const articulations = child(notations, "articulations");
    const ties = [
      ...children(element, "tie"),
      ...children(notations, "tied")
    ].map((tie) => tie.attribs.type);
    const voice = number(child(element, "voice"));
    const finger = number(child(tech, "fingering"));
    const pluck = text(child(tech, "pluck"));
    const marks = children(tech, "other-technical").map(text);
    const techniques: TabTechnique[] = [];
    if (
      marks.includes("P.M.") ||
      text(child(child(element, "play"), "mute")) === "palm"
    )
      techniques.push("palmMute");
    if (ties.includes("let-ring") || marks.includes("let ring"))
      techniques.push("letRing");
    const accidental = text(
      child(element, "accidental")
    ) as TabNote["accidental"];
    const modification = child(element, "time-modification");
    const actual = number(child(modification, "actual-notes"));
    const normal = number(child(modification, "normal-notes"));
    const denominator =
      tupletUnits[
        text(child(modification, "normal-type")) || text(child(element, "type"))
      ];
    (tom ? toms : notes).push({
      midi,
      position,
      tiedFrom: ties.includes("stop"),
      note: {
        tick,
        duration,
        ...(ties.includes("start") ? { tie: true } : {}),
        ...(inRange(voice, 1, 4) ? { voice } : {}),
        ...(inRange(finger, 1, 4) ? { leftFinger: finger } : {}),
        ...(isTabRightFinger(pluck) ? { rightFinger: pluck } : {}),
        ...(child(notations, "fermata") ? { fermata: true } : {}),
        ...(child(articulations, "strong-accent")
          ? { accent: "strong" as const }
          : child(articulations, "accent")
            ? { accent: "accent" as const }
            : {}),
        ...(techniques.length ? { techniques } : {}),
        ...(["sharp", "flat", "natural", "double-sharp", "flat-flat"].includes(
          accidental ?? ""
        )
          ? { accidental }
          : {}),
        ...(denominator && inRange(actual, 2, 16) && inRange(normal, 1, 16)
          ? { tuplet: { actual, normal, denominator } }
          : {})
      }
    });
  }
  // The mobile kit has no tom samples. Reserve the real hits first, then
  // approximate toms on a free drum head, independent of XML voice order.
  for (const entry of toms) {
    const { tick } = entry.note;
    const used = drumRows.get(tick) ?? new Set<number>();
    const lane = [2, 1, 0].find((row) => !used.has(row));
    if (lane === undefined) continue;
    entry.position = drumPosition(lane);
    used.add(lane);
    drumRows.set(tick, used);
    notes.push(entry);
  }
  return {
    measures,
    notes,
    rests,
    tuning: soundingTuning,
    capo,
    tempos,
    chords,
    repeats,
    keySignature,
    percussion,
    trackName: text(child(info, "part-name")).slice(0, 80)
  };
}

function compactDirectNotes(notes: (TabNote & TabRest)[]) {
  const attacks: (TabNote & TabRest)[] = [];
  const last = new Map<number, TabNote & TabRest>();
  for (const note of notes) {
    const head = last.get(note.string);
    if (head && continuesTie(head, note)) {
      head.duration = roundTabTick(note.tick + note.duration - head.tick);
      delete head.tuplet;
      if (!note.tie) delete head.tie;
    } else {
      attacks.push(note);
      last.set(note.string, note);
    }
  }
  return attacks;
}

function* assignPositions(
  notes: VoiceNote[],
  tuning: number[]
): ParserWork<(TabNote & TabRest)[]> {
  // Reserve explicit positions first, then let ties keep their strings
  // before assigning new attacks at the same tick.
  notes.sort(
    (a, b) =>
      a.note.tick - b.note.tick ||
      Number(!!b.position) - Number(!!a.position) ||
      Number(b.tiedFrom) - Number(a.tiedFrom)
  );
  const result: (TabNote & TabRest)[] = [];
  const last: ((TabNote & TabRest) | undefined)[] = Array(6);
  for (let first = 0; first < notes.length; ) {
    let end = first + 1;
    while (
      end < notes.length &&
      notes[end].note.tick === notes[first].note.tick
    )
      end++;
    const group: VoiceNote[] = [];
    for (let i = first; i < end; i++) {
      const entry = notes[i];
      const { position, note } = entry;
      // A tie stop can be repeated without the stop mark in the same
      // chord. Sorting puts the marked copy first in either XML order.
      const duplicate =
        position &&
        group.find(
          (other) =>
            other.tiedFrom &&
            other.position?.string === position.string &&
            other.position.fret === position.fret &&
            other.note.duration === note.duration &&
            other.note.voice === note.voice
        );
      if (duplicate) {
        if (note.tie) duplicate.note.tie = true;
      } else group.push(entry);
      if (group.length > tuning.length) return invalid();
    }
    const choices = group.map(({ position, note, midi, tiedFrom }) =>
      position
        ? [position]
        : tuning
            .flatMap((open, string) => {
              const fret = midi - open;
              const previous = last[string];
              return inRange(fret, 0, 24) &&
                (!previous ||
                  roundTabTick(previous.tick + previous.duration) <= note.tick)
                ? [
                    {
                      string,
                      fret,
                      preferred: !!(
                        tiedFrom &&
                        previous &&
                        continuesTie(previous, { ...note, string, fret })
                      )
                    }
                  ]
                : [];
            })
            .sort(
              (a, b) =>
                Number(b.preferred) - Number(a.preferred) ||
                a.fret - b.fret ||
                b.string - a.string
            )
    );
    const slots: Position[] = [];
    const find = (index: number, used: number): boolean => {
      if (index === choices.length) return true;
      for (const position of choices[index]) {
        const bit = 1 << position.string;
        if (used & bit) continue;
        slots[index] = position;
        if (find(index + 1, used | bit)) return true;
      }
      return false;
    };
    if (!find(0, 0)) return invalid();
    group.forEach(({ note: event }, index) => {
      const { string, fret } = slots[index];
      const note = { ...event, string, fret };
      last[string] = note;
      result.push(note);
    });
    first = end;
    if (result.length % 64 < group.length) yield;
  }
  return result;
}

function mergeSpans(events: TabRest[]) {
  const result: { start: number; end: number }[] = [];
  for (const { tick, duration } of [...events].sort(
    (a, b) => a.tick - b.tick
  )) {
    const end = roundTabTick(tick + duration);
    const last = result.at(-1);
    if (last && tick <= last.end) last.end = Math.max(last.end, end);
    else result.push({ start: tick, end });
  }
  return result;
}

function silentRests(rests: TabRest[], notes: TabRest[]): TabRest[] {
  const sounding = mergeSpans(notes);
  const result: TabRest[] = [];
  let next = 0;
  for (const { start, end } of mergeSpans(rests)) {
    let cursor = start;
    while (next < sounding.length && sounding[next].end <= cursor) next++;
    for (
      let index = next;
      index < sounding.length && sounding[index].start < end;
      index++
    ) {
      const note = sounding[index];
      if (note.start > cursor)
        result.push({
          tick: cursor,
          duration: roundTabTick(note.start - cursor)
        });
      cursor = Math.max(cursor, note.end);
    }
    if (cursor < end)
      result.push({ tick: cursor, duration: roundTabTick(end - cursor) });
  }
  return result;
}

export function importMusicXml(xml: string, fileName: string) {
  return finishParser(parseMusicXml(xml, fileName));
}

export function importMusicXmlAsync(
  xml: string,
  fileName: string,
  signal?: AbortSignal
) {
  return finishParserAsync(
    parseMusicXml(xml, fileName),
    signal,
    true,
    backgroundTurn
  );
}

// These containers have element-only content. Leave all text in titles,
// directions and other value fields intact, even across parser chunks.
const containers = new Set([
  "part",
  "measure",
  "note",
  "pitch",
  "unpitched",
  "notations",
  "technical"
]);
class ScoreHandler extends DomHandler {
  inPartwiseRoot() {
    const root = this.tagStack[1];
    return (
      this.tagStack.length === 2 &&
      DomUtils.isTag(root) &&
      name(root) === "score-partwise"
    );
  }

  override ontext(data: string) {
    const parent = this.tagStack[this.tagStack.length - 1];
    if (DomUtils.isTag(parent) && containers.has(name(parent)) && !data.trim())
      return;
    super.ontext(data);
  }
}

// A verified snapshot supplies the notes. Still parse the complete XML to
// check the root and read titles, including entities and namespaced tags.
function snapshotHandler(handler: ScoreHandler) {
  let skipped = 0;
  return {
    onopentag(tag: string, attributes: Record<string, string>) {
      if (skipped || (localName(tag) === "part" && handler.inPartwiseRoot())) {
        skipped++;
        return;
      }
      handler.onopentag(tag, attributes);
    },
    onclosetag() {
      if (skipped) skipped--;
      else handler.onclosetag();
    },
    ontext(data: string) {
      if (!skipped) handler.ontext(data);
    }
  };
}

function* parseMusicXml(xml: string, fileName: string) {
  const snapshot = yield* readTabSnapshot(xml);
  if (snapshot) yield;
  const options = { xmlMode: true };
  const handler = new ScoreHandler(undefined, options);
  const parser = new Parser(
    snapshot ? snapshotHandler(handler) : handler,
    options
  );
  const chunk = 16 * 1024;
  for (let offset = 0; offset < xml.length; offset += chunk) {
    parser.write(xml.slice(offset, offset + chunk));
    yield;
  }
  parser.end();
  const document = handler.root;
  const roots = document.children.filter(DomUtils.isTag);
  if (roots.length !== 1) return invalid();
  const root = roots[0];
  const title =
    (
      text(child(child(root, "work"), "work-title")) ||
      text(child(root, "movement-title")) ||
      fileName.replace(/\.[^.]+$/, "") ||
      "MusicXML"
    )
      .trim()
      .slice(0, songFieldLimits.title) || "MusicXML";
  if (snapshot && name(root) === "score-partwise")
    return { title, tab: snapshot };
  const metadata = new Map(
    children(child(root, "part-list"), "score-part").map((part) => [
      part.attribs.id,
      part
    ])
  );
  const sources = partMeasures(root);
  if (!sources.length) return invalid();
  const timeline = sources.reduce((longest, part) =>
    part.bars.length > longest.bars.length ? part : longest
  );
  // Guitar Pro 6 writes raw MIDI keys instead of MusicXML's one-based values.
  const encoding = child(child(root, "identification"), "encoding");
  const drumOffset = children(encoding, "software").some((entry) =>
    /^Guitar Pro 6\b/i.test(text(entry))
  )
    ? 0
    : 1;
  const first = yield* readPart(
    timeline.bars,
    metadata.get(timeline.id),
    drumOffset
  );
  const parts = [];
  for (const part of sources) {
    parts.push(
      part === timeline
        ? first
        : yield* readPart(
            part.bars,
            metadata.get(part.id),
            drumOffset,
            first.measures
          )
    );
  }
  const originalMeasures = first.measures;
  const { numerator: beatsPerBar, denominator: beatUnit } = originalMeasures[0];
  // The editor stores partial measures in whole beats. Right-align a shorter
  // pickup and pad the end of a short final bar without rounding its notes.
  const paddedLength = ({ length, denominator }: Measure) => {
    const unit = 96 / denominator;
    return Math.ceil(length / unit) * unit;
  };
  const lead = paddedLength(originalMeasures[0]) - originalMeasures[0].length;
  const measures = originalMeasures.map((measure, index) => ({
    ...measure,
    tick: index ? roundTabTick(measure.tick + lead) : 0,
    length:
      index === 0 || index === originalMeasures.length - 1
        ? paddedLength(measure)
        : measure.length
  }));
  const markings = [
    ...new Map(parts.flatMap((part) => [...part.tempos])).entries()
  ]
    .map(
      ([tick, tempo]) =>
        [tick === 0 ? 0 : roundTabTick(tick + lead), tempo] as const
    )
    .sort((a, b) => a[0] - b[0]);
  const tempo = markings[0]?.[0] === 0 ? markings[0][1] : TAB_DEFAULT_TEMPO;
  const timed =
    measures.some(
      ({ numerator, denominator, length }) =>
        numerator !== beatsPerBar ||
        denominator !== beatUnit ||
        length !== (numerator * 96) / denominator
    ) ||
    markings.some(([, bpm]) => bpm !== tempo) ||
    tempo < 40 ||
    tempo > 200;
  let seconds = 0,
    previousTick = 0,
    currentTempo = tempo,
    marking = 0;
  const grid = timed
    ? readGrid(
        measures.map(({ tick, numerator, denominator, length }, index) => {
          const unit = 96 / denominator;
          const count = length / unit;
          if (!Number.isInteger(count) || count < 1) return invalid();
          const beats = Array.from({ length: count + 1 }, (_, beat) => {
            const at = tick + beat * unit;
            while (marking < markings.length && markings[marking][0] <= at) {
              const [change, bpm] = markings[marking++];
              seconds +=
                ((change - previousTick) * 60) /
                (currentTempo * TAB_TICKS_PER_BEAT);
              previousTick = change;
              currentTempo = bpm;
            }
            seconds +=
              ((at - previousTick) * 60) / (currentTempo * TAB_TICKS_PER_BEAT);
            previousTick = at;
            return seconds;
          });
          return {
            tick,
            numerator,
            denominator,
            beats,
            ...(count < numerator
              ? index === 0
                ? { pickup: true }
                : { incomplete: true }
              : {})
          };
        }),
        TAB_MAX_BARS,
        "tablature"
      )
    : undefined;
  if (timed && !grid) return invalid();
  const direct = children(encoding, "software").some(
    (entry) => text(entry) === "FreeTune Direct"
  );
  const tracks = [];
  for (const part of parts) {
    const positioned = yield* assignPositions(part.notes, part.tuning);
    const notes =
      direct && !part.percussion ? compactDirectNotes(positioned) : positioned;
    const rests = silentRests(part.rests, notes);
    if (lead)
      for (const event of [...notes, ...rests])
        event.tick = roundTabTick(event.tick + lead);
    tracks.push({
      version: 3 as const,
      tempo,
      beatUnit,
      beatsPerBar,
      barCount: measures.length,
      grid,
      notes,
      rests,
      keySignature: part.keySignature,
      trackName: part.trackName,
      ...(part.percussion
        ? { instrument: "drums" as const }
        : {
            ...(part.tuning.length === 4
              ? { instrument: "bass" as const }
              : {}),
            tuning: part.tuning,
            capo: part.capo
          }),
      chords: [...part.chords]
        .sort(([a], [b]) => a - b)
        .map(([tick, name]) => ({ tick: roundTabTick(tick + lead), name }))
    });
    yield;
  }
  if (!tracks.some((track) => track.notes.length || track.rests.length))
    return invalid();
  const tab = normalizeTablature({
    ...tracks[0],
    tracks: tracks.slice(1),
    repeats: parts.find((part) => part.repeats.length)?.repeats
  });
  if (!tab) return invalid();
  return { title, tab };
}
