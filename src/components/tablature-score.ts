import { writtenTuplet } from "./note-values";
import { tabSnapshotWork } from "./tablature-xml-snapshot";
import { finishParser } from "./cooperative-work";
import { barStart, scoreBars } from "./score-grid";
import { tablatureTrack } from "./tablature-tracks";
import { drumLane, TAB_DRUMS } from "./tablature-drums";
import {
  BASS_TUNING,
  TAB_TICKS_PER_BEAT,
  TAB_TUNING,
  continuesTie,
  tabEventOffset,
  tabNoteDuration,
  tabTickEnd,
  tablatureLength,
  type TabAccidental,
  type TabKey,
  type TabNote,
  type Tablature
} from "./tablature";

export const pitchLetters = ["C", "D", "E", "F", "G", "A", "B"];
const naturalPitches = [0, 2, 4, 5, 7, 9, 11];
export const scoreRoot = (name: string) =>
  (naturalPitches[pitchLetters.indexOf(name[0])] +
    (name[1] === "#" ? 1 : name[1] === "b" ? -1 : 0) +
    12) %
  12;
const sharpOrder = [3, 0, 4, 1, 5, 2, 6];
const flatOrder = [...sharpOrder].reverse();
const majorKeys = [
  "C♭",
  "G♭",
  "D♭",
  "A♭",
  "E♭",
  "B♭",
  "F",
  "C",
  "G",
  "D",
  "A",
  "E",
  "B",
  "F♯",
  "C♯"
];
const minorKeys = [
  "A♭",
  "E♭",
  "B♭",
  "F",
  "C",
  "G",
  "D",
  "A",
  "E",
  "B",
  "F♯",
  "C♯",
  "G♯",
  "D♯",
  "A♯"
];
export const tabKeys: TabKey[] = majorKeys.flatMap((_, index) => [
  { fifths: index - 7, mode: "major" },
  { fifths: index - 7, mode: "minor" }
]);
export const tabKeyName = ({ fifths, mode }: TabKey) =>
  (mode === "major" ? majorKeys : minorKeys)[fifths + 7];
export const keyAccidental = (letter: number, key?: TabKey) => {
  const fifths = key?.fifths ?? 0;
  return (fifths < 0 ? flatOrder : sharpOrder)
    .slice(0, Math.abs(fifths))
    .includes(letter)
    ? Math.sign(fifths)
    : 0;
};
export const accidentalAlter = {
  sharp: 1,
  flat: -1,
  natural: 0,
  "double-sharp": 2,
  "flat-flat": -2
} as const;
export const accidentalSign = {
  [-2]: "♭♭",
  [-1]: "♭",
  0: "♮",
  1: "♯",
  2: "𝄪"
} as const;

export function scorePitch(
  midi: number,
  key?: TabKey,
  accidental?: TabAccidental
) {
  const preferred = accidental ? accidentalAlter[accidental] : undefined;
  const alterations =
    preferred === 2 || preferred === -2
      ? ([-1, 0, 1, preferred] as const)
      : ([-1, 0, 1] as const);
  const candidates = naturalPitches.flatMap((pitch, letter) =>
    alterations.flatMap((alter) =>
      (midi - pitch - alter) % 12 === 0
        ? [{ letter, alter, octave: (midi - pitch - alter) / 12 - 1 }]
        : []
    )
  );
  return (
    candidates.find(({ alter }) => alter === preferred) ??
    candidates.find(
      ({ letter, alter }) => alter === keyAccidental(letter, key)
    ) ??
    candidates.find(
      ({ alter }) => alter === (key && key.fifths < 0 ? -1 : 1)
    ) ??
    candidates[0]
  );
}

const escapeXml = (text: string) =>
  text.replace(
    /[&<>"']/g,
    (char) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&apos;"
      })[char]!
  );
const durationTypes = [
  "whole",
  "half",
  "quarter",
  "eighth",
  "16th",
  "32nd",
  "64th",
  "128th"
];
const xmlDuration = (ticks: number) => Math.round(ticks * 960);

const ordinaryLengths = durationTypes.map(
  (_, index) => (TAB_TICKS_PER_BEAT * 4) / 2 ** index
);
function noteType(ticks: number, tuplet?: TabNote["tuplet"]) {
  for (const [index, type] of durationTypes.entries()) {
    const length = (TAB_TICKS_PER_BEAT * 4) / 2 ** index;
    const writtenTicks = tuplet
      ? (ticks * tuplet.actual) / tuplet.normal
      : ticks;
    if (Math.abs(length - writtenTicks) < 0.001) return `<type>${type}</type>`;
    if (Math.abs(length * 1.5 - writtenTicks) < 0.001)
      return `<type>${type}</type><dot/>`;
  }
  return "";
}

const timeModification = (tuplet?: TabNote["tuplet"]) =>
  tuplet
    ? `<time-modification><actual-notes>${tuplet.actual}</actual-notes><normal-notes>${tuplet.normal}</normal-notes></time-modification>`
    : "";

function writtenDurations(ticks: number, compatibility: boolean): number[] {
  // Older readers need an explicit type even for off-grid fragments.
  if (
    compatibility &&
    Number.isInteger(ticks) &&
    ticks > 0 &&
    !noteType(ticks)
  ) {
    const result: number[] = [];
    while (ticks > 0) {
      const length = [96, 48, 24, 12, 6, 3, 2, 1].find((v) => v <= ticks)!;
      if (noteType(ticks) || writtenTuplet(ticks)) return [...result, ticks];
      result.push(length);
      ticks -= length;
    }
    return result;
  }
  let remaining = xmlDuration(ticks);
  if (noteType(ticks) || remaining % xmlDuration(ordinaryLengths.at(-1)!) !== 0)
    return [ticks];
  const durations: number[] = [];
  for (const length of ordinaryLengths) {
    const units = xmlDuration(length);
    while (remaining >= units) {
      durations.push(length);
      remaining -= units;
    }
  }
  return durations;
}

export type ScoreGroup = { start: number; end: number; notes: TabNote[] };

export function writtenScoreGroup(group: ScoreGroup, compatibility: boolean) {
  if (group.notes.some((note) => note.tuplet)) return [group];
  let at = group.start;
  return writtenDurations(group.end - group.start, compatibility).map(
    (length) => {
      const segment = { ...group, start: at, end: tabTickEnd(at, length) };
      at = segment.end;
      return segment;
    }
  );
}

/** Split a single voice at each change of sounding notes, keeping the
 * original note objects for ties, editing and playback. Input is chronological. */
export function sliceScoreVoice(groups: ScoreGroup[]): ScoreGroup[] {
  const changes = [...new Set(groups.flatMap((g) => [g.start, g.end]))].sort(
    (a, b) => a - b
  );
  let active: ScoreGroup[] = [],
    next = 0;
  const slices: ScoreGroup[] = [];
  for (const [idx, start] of changes.entries()) {
    active = active.filter((g) => g.end > start);
    while (groups[next]?.start === start) active.push(groups[next++]);
    if (active.length)
      slices.push({
        start,
        end: changes[idx + 1],
        notes: active.flatMap((g) => g.notes)
      });
  }
  return slices;
}

// Keep the traditional transposed guitar score as the default. TAB uses
// sounding pitch and numbers strings from high E (1) to low E (6).
function* tablatureMusicXmlMeasures(
  tab: Tablature,
  barCount: number,
  asTab: boolean,
  partId: string,
  compatibility: boolean,
  unit: (ticks: number) => number
): Generator<void, string[]> {
  // A direction carries playback timing in readers that ignore standalone sound.
  // Leave its text empty so measured beat changes don't fill the printed score.
  const playbackTempo = (bpm: number, offset = 0) =>
    `<direction><direction-type><words/></direction-type>${offset ? `<offset sound="yes">${unit(offset)}</offset>` : ""}<sound tempo="${bpm}"/></direction>`;
  const drums = tab.instrument === "drums";
  asTab &&= !drums;
  const tuning =
    tab.tuning ?? (tab.instrument === "bass" ? BASS_TUNING : TAB_TUNING);
  // MusicXML staff-tuning describes the strings before fitting the capo.
  // The sounding pitches below already include it.
  const capo = tab.capo ?? 0;
  const clef = drums
    ? "<clef><sign>percussion</sign></clef>"
    : asTab
      ? `<clef><sign>TAB</sign><line>${tuning.length - 1}</line></clef><staff-details><staff-lines>${tuning.length}</staff-lines>${tuning
          .map((midi, i) => {
            const { letter, alter, octave } = scorePitch(
              midi - capo,
              tab.keySignature
            );
            return `<staff-tuning line="${i + 1}"><tuning-step>${pitchLetters[letter]}</tuning-step>${alter ? `<tuning-alter>${alter}</tuning-alter>` : ""}<tuning-octave>${octave}</tuning-octave></staff-tuning>`;
          })
          .join("")}${capo ? `<capo>${capo}</capo>` : ""}</staff-details>`
      : tab.instrument === "bass"
        ? "<clef><sign>F</sign><line>4</line></clef><transpose><chromatic>0</chromatic><octave-change>-1</octave-change></transpose>"
        : "<clef><sign>G</sign><line>2</line></clef><transpose><chromatic>0</chromatic><octave-change>-1</octave-change></transpose>";
  const notesAt = new Map<string, TabNote>();
  const endsAt = new Map<string, TabNote>();
  const hasTies = tab.notes.some((note) => note.tie);
  let processed = 0;
  if (hasTies) {
    for (const note of tab.notes) {
      if (++processed % 256 === 0) yield;
      notesAt.set(`${note.string}:${note.tick}`, note);
      const end = tabTickEnd(note.tick, tabNoteDuration(note));
      endsAt.set(`${note.string}:${end}`, note);
    }
  }
  const groups = new Map<string, ScoreGroup>();
  const writtenPitches = new Map<TabNote, ReturnType<typeof scorePitch>>();
  for (const note of tab.notes) {
    if (++processed % 256 === 0) yield;
    const previous = hasTies && endsAt.get(`${note.string}:${note.tick}`);
    const tiedPitch =
      previous && continuesTie(previous, note)
        ? writtenPitches.get(previous)
        : undefined;
    writtenPitches.set(
      note,
      tiedPitch ??
        scorePitch(
          tuning[note.string] + note.fret + (asTab ? 0 : 12),
          tab.keySignature,
          note.accidental
        )
    );
    const end = tabTickEnd(note.tick, tabNoteDuration(note));
    const key = `${note.tick}:${end}:${note.voice ?? 1}`;
    const group = groups.get(key) ?? { start: note.tick, end, notes: [] };
    group.notes.push(note);
    groups.set(key, group);
  }
  // Allocate each voice before splitting it into measures, so a sustain
  // crossing a bar line keeps the same voice on both sides of its tie.
  type Voice = {
    number: number;
    end: number;
    groups: ScoreGroup[];
    reserved: boolean;
  };
  const voices: Voice[] = [{ number: 1, end: 0, groups: [], reserved: false }];
  for (const group of groups.values()) {
    if (++processed % 256 === 0) yield;
    const number = group.notes[0].voice;
    if (number === undefined) continue;
    const voice = voices.find((line) => line.number === number);
    if (voice) voice.reserved = true;
    else voices.push({ number, end: 0, groups: [], reserved: true });
  }
  let nextVoice = 2;
  for (const group of [...groups.values()].sort(
    (a, b) => a.start - b.start || b.end - a.end
  )) {
    if (++processed % 256 === 0) yield;
    const preferred = group.notes[0].voice ?? 1;
    let voice =
      voices.find(
        (line) => line.number === preferred && line.end <= group.start
      ) ?? voices.find((line) => !line.reserved && line.end <= group.start);
    if (!voice) {
      while (voices.some((line) => line.number === nextVoice)) nextVoice++;
      voice = { number: nextVoice++, end: 0, groups: [], reserved: false };
      voices.push(voice);
    }
    voice.groups.push(group);
    voice.end = group.end;
  }
  // GP6 accepts only four voices. Slice overlapping notes at every change
  // of the sounding chord. Keep unisons apart so ties target the right string.
  if (compatibility && voices.some((v) => v.number > 4)) {
    voices.length = 0;
    const ends = new Map<number, number[]>();
    for (const note of [...tab.notes].sort((a, b) => a.tick - b.tick)) {
      if (++processed % 256 === 0) yield;
      const pitch = tuning[note.string] + note.fret;
      const lanes = ends.get(pitch) ?? [0, 0, 0, 0];
      const i = Math.max(
        0,
        lanes.findIndex((end) => end <= note.tick)
      );
      const end = tabTickEnd(note.tick, tabNoteDuration(note));
      lanes[i] = Math.max(lanes[i], end);
      ends.set(pitch, lanes);
      voices[i] ??= { number: i + 1, end: 0, groups: [], reserved: false };
      voices[i].groups.push({ start: note.tick, end, notes: [note] });
    }
    for (const voice of voices) voice.groups = sliceScoreVoice(voice.groups);
  }
  voices.sort((a, b) => a.number - b.number);
  const groupOffsets = voices.map(() => 0);
  const rests = tab.rests ?? [];
  let restOffset = 0;
  let lastTempo = tab.tempo;
  const bars: string[] = [];
  for (let bar = 0; bar < barCount; bar++) {
    yield;
    const start = barStart(tab, bar),
      end = barStart(tab, bar + 1),
      barTicks = end - start;
    const measure = tab.grid?.[bar],
      previous = tab.grid?.[bar - 1];
    let openingTempo = tab.tempo;
    let playback = "";
    // The grid is shared by all parts. Export changes once, in quarter BPM.
    if (partId === "P1" && measure) {
      const { beats, denominator } = measure;
      const scale = tab.tempo / (tab.sourceTempo ?? tab.tempo);
      for (let i = 0; i + 1 < beats.length; i++) {
        const bpm = Number(
          ((240 * scale) / (denominator * (beats[i + 1] - beats[i]))).toFixed(6)
        );
        if (bpm === lastTempo) continue;
        lastTempo = bpm;
        if (bar === 0 && i === 0) {
          openingTempo = bpm;
          continue;
        }
        playback += playbackTempo(
          bpm,
          (i * 4 * TAB_TICKS_PER_BEAT) / denominator
        );
      }
    } else if (partId === "P1" && lastTempo !== tab.tempo) {
      playback = playbackTempo(tab.tempo);
      lastTempo = tab.tempo;
    }
    const meter = `<time><beats>${measure?.numerator ?? tab.beatsPerBar}</beats><beat-type>${measure?.denominator ?? tab.beatUnit ?? 4}</beat-type></time>`;
    const data = voices
      .map((voice, index) => {
        const groups = voice.groups;
        while (
          groupOffsets[index] < groups.length &&
          groups[groupOffsets[index]].end <= start
        )
          groupOffsets[index]++;
        let limit = groupOffsets[index];
        while (limit < groups.length && groups[limit].start < end) limit++;
        const measureGroups = groups
          .slice(groupOffsets[index], limit)
          .flatMap((group) => {
            const first = Math.max(start, group.start);
            const last = Math.min(end, group.end);
            return writtenScoreGroup(
              { ...group, start: first, end: last },
              compatibility
            );
          });
        if (index > 0 && !measureGroups.length) return "";
        let cursor = start;
        const voiceNumber = voice.number;
        const silence = (ticks: number) => {
          if (ticks <= 0) return "";
          const duration = `<duration>${xmlDuration(ticks)}</duration>`;
          if (index > 0 && !compatibility)
            return `<forward>${duration}<voice>${voiceNumber}</voice></forward>`;
          const rest = (length: number, type: string, measure = false) =>
            `<note><rest${measure ? ' measure="yes"' : ""}/><duration>${unit(length)}</duration><voice>${voiceNumber}</voice>${type}${compatibility ? "<staff>1</staff>" : ""}</note>`;
          if (!compatibility && xmlDuration(ticks) === xmlDuration(barTicks))
            return rest(ticks, "", true);
          return writtenDurations(ticks, compatibility)
            .map((length) => {
              const tuplet = writtenTuplet(length);
              return rest(
                length,
                noteType(length, tuplet) + timeModification(tuplet)
              );
            })
            .join("");
        };
        const gap = (until: number) => {
          if (index > 0) return silence(until - cursor);
          let at = cursor;
          let output = "";
          while (restOffset < rests.length) {
            const rest = rests[restOffset];
            if (rest.tick >= until) break;
            const release = tabTickEnd(rest.tick, rest.duration);
            const restStart = Math.max(at, rest.tick);
            const restEnd = Math.min(until, release);
            if (restEnd > restStart) {
              output += silence(restStart - at) + silence(restEnd - restStart);
              at = restEnd;
            }
            // Leave a rest that crosses the bar for the next measure.
            if (release > until) break;
            restOffset++;
          }
          return output + silence(until - at);
        };
        const attacks = measureGroups
          .map((group) => {
            const prefix = gap(group.start);
            cursor = group.end;
            return (
              prefix +
              group.notes
                .map((note, chordIndex) => {
                  const pitch = writtenPitches.get(note)!;
                  const noteEnd = tabTickEnd(note.tick, tabNoteDuration(note));
                  const prev =
                    hasTies && endsAt.get(`${note.string}:${note.tick}`);
                  const next =
                    note.tie && notesAt.get(`${note.string}:${noteEnd}`);
                  const tiedFrom =
                    note.tick < group.start ||
                    (prev && continuesTie(prev, note));
                  const tiedTo =
                    noteEnd > group.end || (next && continuesTie(note, next));
                  const ties = [
                    ...(tiedFrom ? ["stop"] : []),
                    ...(tiedTo ? ["start"] : [])
                  ];
                  const ticks = group.end - group.start;
                  const tuplet =
                    (group.start === note.tick && group.end === noteEnd
                      ? note.tuplet
                      : note.tuplet &&
                        writtenTuplet(ticks, note.tuplet.actual)) ??
                    (compatibility ? writtenTuplet(ticks) : undefined);
                  const ring =
                    !tiedFrom && note.techniques?.includes("letRing")
                      ? '<tied type="let-ring"/>'
                      : "";
                  const mute =
                    !tiedFrom && note.techniques?.includes("palmMute")
                      ? "<other-technical>P.M.</other-technical>"
                      : "";
                  const position = asTab
                    ? `<string>${tuning.length - note.string}</string><fret>${note.fret}</fret>`
                    : "";
                  const fingers =
                    group.start === note.tick
                      ? `${note.leftFinger ? `<fingering>${note.leftFinger}</fingering>` : ""}${note.rightFinger ? `<pluck>${note.rightFinger}</pluck>` : ""}`
                      : "";
                  const technical =
                    position || mute || fingers || (compatibility && ring)
                      ? `<technical>${position}${mute}${fingers}${compatibility && ring ? "<other-technical>let ring</other-technical>" : ""}</technical>`
                      : "";
                  const fermata =
                    note.fermata && group.end === noteEnd && !chordIndex
                      ? "<fermata/>"
                      : "";
                  const lane = drumLane(note.string, note.fret);
                  const drum = drums ? TAB_DRUMS[lane] : undefined;
                  const pitched = drum
                    ? `<unpitched><display-step>${drum.step}</display-step><display-octave>${drum.octave}</display-octave></unpitched>`
                    : `<pitch><step>${pitchLetters[pitch.letter]}</step>${pitch.alter ? `<alter>${pitch.alter}</alter>` : ""}<octave>${pitch.octave}</octave></pitch>`;
                  const instrument = drum
                    ? `<instrument id="${partId}-I${lane + 1}"/>`
                    : compatibility || tab.instrument === "bass"
                      ? `<instrument id="${partId}-I1"/>`
                      : "";
                  const notehead = !drum
                    ? ""
                    : drum.sample === "hatOpen"
                      ? "<notehead>circle-x</notehead>"
                      : drum.sample === "cymbal"
                        ? '<notehead font-weight="bold">x</notehead>'
                        : note.string >= 3
                          ? "<notehead>x</notehead>"
                          : `<notehead${drum.sample === "snareSoft" ? ' parentheses="yes"' : ""}>normal</notehead>`;
                  const articulation =
                    !tiedFrom && note.accent === "accent"
                      ? "<articulations><accent/></articulations>"
                      : !tiedFrom && note.accent === "strong"
                        ? "<articulations><strong-accent/></articulations>"
                        : "";
                  return `<note>${chordIndex ? "<chord/>" : ""}${pitched}<duration>${unit(ticks)}</duration>${ties.map((type) => `<tie type="${type}"/>`).join("")}${instrument}<voice>${voiceNumber}</voice>${noteType(ticks, tuplet)}${!drum && note.accidental && accidentalAlter[note.accidental] === pitch.alter && group.start === note.tick ? `<accidental>${note.accidental}</accidental>` : ""}${timeModification(tuplet)}${notehead}${compatibility ? "<staff>1</staff>" : ""}${ties.length || ring || technical || fermata || articulation ? `<notations>${ties.map((type) => `<tied type="${type}"/>`).join("")}${compatibility ? "" : ring}${fermata}${technical}${articulation}</notations>` : ""}</note>`;
                })
                .join("")
            );
          })
          .join("");
        return (
          (index
            ? `<backup><duration>${unit(barTicks)}</duration></backup>`
            : "") +
          attacks +
          gap(end)
        );
      })
      .join("");
    const attributes =
      bar === 0
        ? `<attributes><divisions>${unit(TAB_TICKS_PER_BEAT)}</divisions>${tab.keySignature ? `<key><fifths>${tab.keySignature.fifths}</fifths><mode>${tab.keySignature.mode}</mode></key>` : ""}${meter}${clef}</attributes>`
        : measure?.numerator !== previous?.numerator ||
            measure?.denominator !== previous?.denominator
          ? `<attributes>${meter}</attributes>`
          : "";
    const startRepeat = tab.repeats?.some((repeat) => repeat.startBar === bar);
    const endRepeat = tab.repeats?.find((repeat) => repeat.endBar === bar);
    const symbols =
      tab.chords
        ?.slice(
          tabEventOffset(tab.chords, start),
          tabEventOffset(tab.chords, end)
        )
        .map(
          ({ name, tick }) =>
            `<direction placement="above"><direction-type><words>${escapeXml(name)}</words></direction-type><offset>${unit(tick - start)}</offset></direction>`
        )
        .join("") ?? "";
    const initialTempo =
      bar === 0 && (!tab.grid || partId === "P1")
        ? `<direction><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${openingTempo}</per-minute></metronome></direction-type><sound tempo="${openingTempo}"/></direction>`
        : "";
    bars[bar] =
      `<measure number="${bar + 1}"${measure?.pickup || measure?.incomplete ? ' implicit="yes"' : ""}>${attributes}${startRepeat ? '<barline location="left"><bar-style>heavy-light</bar-style><repeat direction="forward"/></barline>' : ""}${initialTempo}${playback}${symbols}${data}${endRepeat ? `<barline location="right"><bar-style>light-heavy</bar-style><repeat direction="backward" times="${endRepeat.passes ?? 2}"/></barline>` : ""}</measure>`;
  }
  return bars;
}

export function tablatureMusicXml(
  tab: Tablature,
  title: string,
  asTab = false,
  compatibility = false
): string {
  return finishParser(musicXmlWork(tab, title, asTab, compatibility));
}

export function* musicXmlWork(
  tab: Tablature,
  title: string,
  asTab: boolean,
  compatibility: boolean
): Generator<void, string> {
  const count = (tab.tracks?.length ?? 0) + 1;
  const barCount = scoreBars(tab, tablatureLength(tab));
  // All parts must use the same resolution. Check each emitted duration and
  // offset as it is written so even a late fractional offset keeps full precision.
  let exact = true;
  const unit = (ticks: number) => {
    const value = xmlDuration(ticks);
    if (value % 48 !== 0) exact = false;
    return value;
  };
  const parts = [];
  for (let index = 0; index < count; index++) {
    const id = `P${index + 1}`;
    const part = tablatureTrack(tab, index);
    const bass = part.instrument === "bass";
    const drums = part.instrument === "drums";
    const name =
      part.trackName ||
      (drums
        ? `Drums ${index + 1}`
        : bass
          ? `Bass ${index + 1}`
          : count === 1
            ? "Guitar"
            : `Guitar ${index + 1}`);
    // MIDI channels are 1-based. Reserve channel 10 for percussion.
    const channel = (index % 15) + 1;
    const instruments = drums
      ? TAB_DRUMS.map(
          (drum, lane) =>
            `<score-instrument id="${id}-I${lane + 1}"><instrument-name>${drum.sample}</instrument-name></score-instrument>`
        ).join("") +
        // GP6 reads raw GM keys. MusicXML uses 1-based numbers elsewhere.
        TAB_DRUMS.map(
          (drum, lane) =>
            `<midi-instrument id="${id}-I${lane + 1}"><midi-channel>10</midi-channel><midi-unpitched>${compatibility ? drum.midi : drum.midi + 1}</midi-unpitched><volume>100</volume></midi-instrument>`
        ).join("")
      : compatibility || bass
        ? `<score-instrument id="${id}-I1"><instrument-name>${bass ? "Electric Bass" : "Acoustic Guitar"}</instrument-name></score-instrument><midi-instrument id="${id}-I1"><midi-channel>${channel >= 10 ? channel + 1 : channel}</midi-channel><midi-program>${bass ? 34 : 26}</midi-program><volume>85</volume><pan>0</pan></midi-instrument>`
        : "";
    parts.push({
      id,
      name,
      instruments,
      measures: yield* tablatureMusicXmlMeasures(
        part,
        barCount,
        asTab,
        id,
        compatibility,
        compatibility ? unit : xmlDuration
      )
    });
  }
  yield;
  const header = `<?xml version="1.0" encoding="UTF-8"?>\n<score-partwise version="4.0"><work><work-title>${escapeXml(title)}</work-title></work><part-list>${parts.map(({ id, name, instruments }) => `<score-part id="${id}"><part-name>${escapeXml(name)}</part-name>${instruments}</score-part>`).join("")}</part-list>`;
  const units = /<(duration|offset|divisions)( sound="yes")?>(-?\d+)<\/\1>/g;
  const opening = compatibility
    ? header
        .replace(
          '<score-partwise version="4.0">',
          '<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 2.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">\n<score-partwise version="2.0">'
        )
        .split("><")
        .join(">\n<")
    : header;
  const sections = [opening];
  for (const { id, measures } of parts) {
    sections.push(`<part id="${id}">`);
    if (compatibility) {
      for (const measure of measures) {
        yield;
        const line = exact
          ? measure.replace(
              units,
              (_, tag, sound, value) =>
                `<${tag}${sound ?? ""}>${Number(value) / 48}</${tag}>`
            )
          : measure;
        sections.push(line.split("><").join(">\n<"));
      }
    } else sections.push(measures.join("\n"));
    measures.length = 0;
    sections.push("</part>");
  }
  sections.push("</score-partwise>\n");
  const score = sections.join(compatibility ? "\n" : "");
  sections.length = 0;
  if (!compatibility) return score;
  return asTab ? yield* tabSnapshotWork(score, tab) : score;
}
