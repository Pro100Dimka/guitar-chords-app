// Usage: node audit_scores.cjs REPO scores-directory [second-directory ...] > checks.csv
// Audit generated tablatures without reading a reference or changing predictions.
const fs = require("node:fs"),
  path = require("node:path");
const [repo, ...dirs] = process.argv.slice(2);
if (!repo || !dirs.length) throw Error("Expected checkout and score directory");
const root = path.resolve(repo);
require(root + "/scripts/load-app-typescript.cjs");
/** @param {string} name */
const src = (name) => require(root + "/src/" + name + ".ts");
const {
  normalizeTablature,
  sameTablature,
  tabNoteDuration,
  tabNoteEnd,
  tabTickEnd,
  tabEventOffset
} = src("components/tablature");
const { tablatureTrack, scorePlaybackTab } = src("components/tablature-tracks");
const { tabBarCoverage } = src("screens/play/tablature-editor");
const { barStart, performedTick, musicalTick, audioTime, audioTick } = src(
  "components/score-grid"
);
/** @typedef {import("../../src/components/tablature").TabNote} TabNote */
/** @param {TabNote} n */
const end = (n) => tabTickEnd(n.tick, tabNoteDuration(n));
/** @param {unknown} x */
const quote = (x) =>
  typeof x === "string" ? '"' + x.replaceAll('"', '""') + '"' : x;
const eps = 1 / 1920;
let headers = true;
/**
 * @param {string} name
 * @param {string} dir
 * @param {unknown} raw
 */
function audit(name, dir, raw) {
  const tab = normalizeTablature(raw);
  const r = {
    directory: path.basename(dir),
    id: name,
    normalized: +!!tab,
    roundtrip: +!!(tab && sameTablature(raw, tab)),
    grid: +!!tab?.grid,
    tracks: 0,
    bars: 0,
    notes: 0,
    rests: 0,
    ties: 0,
    coverage_gaps: 0,
    coverage_over: 0,
    overflow: 0,
    rest_overlap: 0,
    dangling_ties: 0,
    tie_voice_change: 0,
    string_overlap: 0,
    voice_overlap: 0,
    multiple_at_same_string: 0,
    fresh_groups: 0,
    stretch_fresh_gt5: 0,
    max_fresh_span: 0,
    stretch_attack_gt5: 0,
    stretch_active_gt5: 0,
    max_attack_span: 0,
    max_active_span: 0,
    nonpositive_time: 0,
    nonmonotone: 0,
    clock_roundtrip_errors: 0,
    playback_count_delta: 0,
    first_gap: "",
    first_overflow: "",
    first_tie: "",
    first_overlap: "",
    first_stretch: "",
    first_fresh_stretch: ""
  };
  if (tab) {
    const playback = scorePlaybackTab(tab);
    for (let ti = 0; ti <= (tab.tracks?.length || 0); ti++) {
      const t = tablatureTrack(tab, ti);
      r.tracks++;
      r.notes += t.notes.length;
      r.rests += t.rests?.length || 0;
      for (let i = 0; i < tab.barCount; i++) {
        r.bars++;
        const c = tabBarCoverage(t, i);
        if (c.covered < c.expected - eps) {
          r.coverage_gaps++;
          r.first_gap ||= `track ${ti + 1} bar ${i + 1} ${c.covered}/${c.expected}`;
        }
        if (c.covered > c.expected + eps) r.coverage_over++;
        if (c.overflow) {
          r.overflow++;
          r.first_overflow ||= `track ${ti + 1} bar ${i + 1}`;
        }
        if (
          !(
            performedTick(t, barStart(t, i + 1)) >
            performedTick(t, barStart(t, i))
          )
        )
          r.nonmonotone++;
      }
      const active = new Map();
      let lastTick = -1,
        lastStart = -1,
        previousStart = -1;
      /** @param {TabNote[]} notes */
      const span = (notes) => {
        const frets = notes.map((n) => n.fret).filter((f) => f > 0);
        return frets.length ? Math.max(...frets) - Math.min(...frets) : 0;
      };
      for (let i = 0; i < t.notes.length; ) {
        const tick = t.notes[i].tick;
        const group = [];
        while (i < t.notes.length && tick === t.notes[i].tick)
          group.push(t.notes[i++]);
        const start = performedTick(t, tick),
          source = audioTime(t, tick);
        if (tick <= lastTick || start <= lastStart || source <= previousStart)
          r.nonmonotone++;
        previousStart = source;
        lastTick = tick;
        lastStart = start;
        if (
          Math.abs(musicalTick(t, start) - tick) > eps ||
          Math.abs(audioTick(t, source) - tick) > eps
        )
          r.clock_roundtrip_errors++;
        const fresh = group.filter((n) => {
          const p = active.get(n.string);
          return !(p?.tie && end(p) === tick && p.fret === n.fret);
        });
        if (fresh.length) r.fresh_groups++;
        const freshSpan = span(fresh);
        r.max_fresh_span = Math.max(r.max_fresh_span, freshSpan);
        if (freshSpan > 5) {
          r.stretch_fresh_gt5++;
          r.first_fresh_stretch ||= `track ${ti + 1} tick ${tick} frets ${fresh.map((x) => x.fret).join("/")}`;
        }
        for (const n of group) {
          const p = active.get(n.string);
          if (p) {
            if (end(p) > tick + eps) {
              r.string_overlap++;
              if ((p.voice ?? 0) === (n.voice ?? 0)) r.voice_overlap++;
              r.first_overlap ||= `track ${ti + 1} string ${n.string} ticks ${p.tick}..${end(p)} and ${tick}`;
            }
            if (p.tick === tick) r.multiple_at_same_string++;
            if (p.tie) {
              if (end(p) !== tick || p.fret !== n.fret) {
                r.dangling_ties++;
                r.first_tie ||= `track ${ti + 1} string ${n.string} tick ${p.tick}`;
              }
              if ((p.voice ?? 0) !== (n.voice ?? 0)) r.tie_voice_change++;
            }
          }
          active.set(n.string, n);
          if (n.tie) r.ties++;
          const release = tabNoteEnd(t, n);
          if (
            !(
              Number.isFinite(source) &&
              source >= 0 &&
              Number.isFinite(start) &&
              start >= 0 &&
              release > tick &&
              performedTick(t, release) > start &&
              audioTime(t, release) > source
            )
          )
            r.nonpositive_time++;
          const rests = t.rests ?? [],
            ri = tabEventOffset(rests, tick);
          if (
            (ri && end(rests[ri - 1]) > tick + eps) ||
            (ri < rests.length && rests[ri].tick < end(n) - eps)
          )
            r.rest_overlap++;
        }
        const current = [...active.values()].filter((n) => end(n) > tick + eps);
        const attack = span(group),
          held = span(current);
        r.max_attack_span = Math.max(attack, r.max_attack_span);
        r.max_active_span = Math.max(held, r.max_active_span);
        if (attack > 5) r.stretch_attack_gt5++;
        if (held > 5) {
          r.stretch_active_gt5++;
          r.first_stretch ||= `track ${ti + 1} tick ${tick} frets ${current.map((x) => x.fret).join("/")}`;
        }
      }
      for (const n of active.values())
        if (n.tie) {
          r.dangling_ties++;
          r.first_tie ||= `track ${ti + 1} string ${n.string} final tick ${n.tick}`;
        }
    }
    r.playback_count_delta = playback.notes.length - r.notes;
  }
  if (headers) {
    console.log(Object.keys(r).join(","));
    headers = false;
  }
  console.log(Object.values(r).map(quote).join(","));
}
for (const directory of dirs)
  for (const entry of fs
    .readdirSync(directory)
    .filter((f) => f.endsWith(".json"))
    .sort()) {
    const value = JSON.parse(
      fs.readFileSync(path.join(directory, entry), "utf-8")
    );
    audit(entry.slice(0, -5), directory, value.tab);
  }
