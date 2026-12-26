import {
  alignBeams,
  notationPitchOffsets,
  tablatureSystemLayout,
  writtenPitch,
  board,
  boardWidth,
  boardLeft,
  stringY,
  bassClef,
  stringNames,
} from "./layout.js";
import {
  TAB_TUNING,
  BASS_TUNING,
  tabNoteSymbols,
  tabBarTicks,
  tabBeatTicks,
} from "./tablature.js";
import { TAB_DRUMS, drumLane } from "./tablature-drums.js";
import { durationParts, tabBarCoverage } from "./tablature-editor.js";
import { staffNotes, staffRests } from "./tablature-rows.js";
import { accidentalSign } from "./tablature-score.js";
import glyphs from "./glyphs.js";
const gold = "#f1cb68",
  ink = "#e1e3db";
const line = (x, y, X, Y, color = "#55594f", width = 0.85) =>
  `<path stroke="${color}" stroke-width="${width}" d="M${x} ${y}L${X} ${Y}"/>`;
const text = (x, y, label, size = 11, color = ink) =>
  `<text x="${x}" y="${y}" fill="${color}" font-size="${size}" text-anchor="middle">${label}</text>`;
export const glyph = (name, x = 0, y = 0, size = 24) =>
  `<svg x="${x}" y="${y}" width="${size}" height="${size}" viewBox="0 0 24 24"><path fill="currentColor" d="${glyphs[name]}"/></svg>`;
export function neck(notes, selected, bass) {
  const { first, last, step } = board(notes),
    tuning = bass ? BASS_TUNING : TAB_TUNING;
  let html = `<defs><linearGradient id="tabNeck" x2="0%" y2="100%"><stop stop-color="#5b3c2b"/><stop offset=".65" stop-color="#352218"/><stop offset="1" stop-color="#4b3223"/></linearGradient></defs><rect x="22" y="4" width="${boardWidth + 9}" height="72" rx="3" fill="url(#tabNeck)"/>`;
  for (const y of [9, 20, 31, 42, 53, 64, 73])
    html += line(23, y, 348, y, "#91654555");
  html += line(boardLeft, 4, boardLeft, 76, "#e6d3ae", first === 1 ? 2.5 : 0.8);
  for (let f = first; f <= last; f++) {
    const x = boardLeft + step * (f - first + 0.5);
    html +=
      line(x + step / 2, 4, x + step / 2, 76, "#aeaa93") +
      text(x, 88, f, 9, gold);
    if ([3, 5, 7, 9, 12, 15, 17, 19, 21, 24].includes(f))
      html += `<circle cx="${x}" cy="40.5" r="1.9" fill="#c5b793"/>`;
  }
  tuning.forEach((_, i) => {
    const y = stringY(i, tuning.length);
    html +=
      text(11, y + 3, stringNames[i], 9, gold) +
      line(22, y, 348, y, "#d5c7a5", 0.5 + (5 - i) * 0.17);
  });
  for (const n of notes) {
    const x = n.fret
        ? boardLeft + step * (n.fret - first + 0.5)
        : boardLeft - 6,
      y = stringY(n.string, tuning.length);
    html +=
      `<circle cx="${x}" cy="${y}" r="${n.fret ? Math.min(7, step * 0.44) : 5.2}" stroke="#eed59a" fill="${!n.fret ? "#211910" : selected === n.string ? "#ee927c" : "#edcc80"}"/>` +
      text(x, y + 3, n.fret, 8, n.fret ? "#211910" : gold);
  }
  return `<svg viewBox="0 0 352 91">${html}</svg>`;
}
export function system(tab, bar, mode, grid, cursor, width) {
  const bass = tab.instrument === "bass",
    drums = tab.instrument === "drums",
    count = bass ? 4 : 6;
  const ticks = tabBarTicks(tab),
    start = bar * ticks,
    end = start + ticks;
  const notes = staffNotes(tab.notes, start, end),
    rests = staffRests(tab.rests, start, end) ?? [];
  const layout = tablatureSystemLayout(tab, bar, 1, 1);
  const notation = mode !== "tabs" && !drums,
    strings = mode !== "notes" || drums;
  const top = layout.top + 18,
    base = notation ? layout.notationHeight + 30 : 34;
  const height = base + (strings ? count * 20 : 0) + 20;
  const cols = new Set(
    [...notes, ...rests].map((n) => Math.max(n.tick, start)),
  );
  for (let t = start; t < end; t += grid) cols.add(t);
  if (cursor.tick >= start && cursor.tick < end) cols.add(cursor.tick);
  const positions = [...cols].sort((a, b) => a - b);
  const w = Math.max(width, layout.minimumWidth, 52 + positions.length * 25);
  const step = (w - 48) / positions.length,
    at = (i) => 42 + (i + 0.5) * step,
    xOf = (t) => at(positions.indexOf(Math.max(t, start)));
  const row = (i) => base + (count - 1 - i) * 20 + 10;
  let html = text(43, 13, bar + 1, 10, gold);
  if (notation) {
    for (let i = 0; i < 5; i++)
      html += line(32, top + 6 * i, w - 6, top + 6 * i);
    html += `<svg x="3" y="${top - 10}" width="24" height="48" viewBox="0 0 24 ${bass ? 30 : 60}"><path d="${bass ? bassClef : glyphs.trebleClef}" fill="${gold}"/></svg>`;
    html +=
      text(37, top + 10, tab.beatsPerBar, 10) +
      text(37, top + 22, tab.beatUnit, 10);
  }
  if (strings)
    for (let i = 0; i < count; i++)
      html +=
        text(15, row(i) + 4, drums ? TAB_DRUMS[i].short : stringNames[i], 11) +
        line(32, row(i), w - 6, row(i));
  const bottom = strings ? row(0) : top + 24;
  for (const x of [32, w - 6])
    html += line(x, notation ? top : row(count - 1), x, bottom, "#a48c58", 1.3);
  positions.forEach((tick, i) => {
    const x = at(i);
    if (!((tick - start) % tabBeatTicks(tab)))
      html += line(x, base - 5, x, base - 1, gold);
    if (tick === cursor.tick) {
      html += '<g class="selectedCell">';
      html +=
        line(x, 19, x, bottom + 8, gold, 1.4) +
        `<circle cx="${x}" cy="19" r="3" fill="${gold}"/>`;
      if (strings)
        html += `<rect x="${x - step / 2 + 1}" y="${row(cursor.string) - 9}" width="${step - 2}" height="18" stroke="${gold}" rx="4" fill="#f7ce6a22"/>`;
      html += "</g>";
    }
  });
  const heads = new Map();
  if (notation) {
    const items = new Map();
    for (const n of notes) {
      const p = writtenPitch(
        n,
        tab.tuning ?? (bass ? BASS_TUNING : TAB_TUNING),
        tab.keySignature,
      );
      const y = top + 24 - (p.step - 37) * 3,
        den = durationParts(n.duration)?.denominator ?? 4;
      const key = [n.tick, n.duration].join(":");
      if (!items.has(key))
        items.set(key, {
          x: xOf(n.tick),
          tick: n.tick,
          duration: n.duration,
          voice: n.voice || 1,
          flags: Math.max(0, Math.log2(den) - 2),
          continued: n.tick < start,
          pitches: [],
        });
      items.get(key).pitches.push({ ...p, y, n });
    }
    const beat = tabBeatTicks(tab),
      group =
        tab.beatUnit === 8 && tab.beatsPerBar % 3 === 0
          ? beat * 3
          : tab.beatsPerBar === 4 && tab.beatUnit === 4
            ? beat * 2
            : beat;
    const beams = alignBeams(
      [...items.values()],
      { top, notationHeight: base - 8 },
      start,
      beat,
      group,
      rests,
    );
    for (const beam of beams)
      html += line(beam.x1, beam.y1, beam.x2, beam.y2, ink, 2.5);
    for (const item of items.values()) {
      const offsets = notationPitchOffsets(
        item.pitches.map((p) => p.step),
        item.up,
        1,
      );
      for (const p of item.pitches)
        heads.set(p.n, item.x + offsets.get(p.step));
      if (item.duration >= 96) continue;
      html += line(item.stemX, item.valueY, item.stemX, item.stemY, ink, 1);
      for (let j = 0; j < item.flags; j++) {
        if (
          beams.some(
            (b) =>
              b.level === j && (b.from === item.tick || b.to === item.tick),
          )
        )
          continue;
        const y = item.stemY + (item.up ? 1 : -1) * 3 * j;
        html += line(
          item.stemX,
          y,
          item.stemX + 5,
          y + (item.up ? 5 : -5),
          ink,
          1.5,
        );
      }
    }
  }
  for (const chord of tab.chords ?? [])
    if (chord.tick >= start && chord.tick < end && cols.has(chord.tick))
      html += text(xOf(chord.tick), 12, chord.name, 11, gold);
  for (const n of notes) {
    const x = xOf(n.tick),
      active = n.tick === cursor.tick && n.string === cursor.string;
    if (strings) {
      const y = row(n.string);
      html += `<g data-tick="${n.tick}">`;
      html +=
        `<rect x="${x - 9}" y="${y - 8}" width="18" height="16" rx="4" fill="${active ? gold : "#101513"}"/>` +
        text(
          x,
          y + 5,
          drums ? TAB_DRUMS[drumLane(n.string, n.fret)].short : n.fret,
          drums ? 9 : 14,
          active ? "#161508" : ink,
        ) +
        "</g>";
    }
    if (notation) {
      const x = heads.get(n);
      const p = writtenPitch(
        n,
        tab.tuning ?? (bass ? BASS_TUNING : TAB_TUNING),
        tab.keySignature,
      );
      const y = top + 24 - (p.step - 37) * 3,
        color = active ? gold : ink;
      for (let d = 6; d <= Math.max(top - y, y - top - 24); d += 6) {
        const yy = y < top ? top - d : top + 24 + d;
        html += line(x - 7, yy, x + 7, yy, ink);
      }
      const duration = durationParts(n.duration),
        den = duration?.denominator ?? 4;
      html += `<ellipse cx="${x}" cy="${y}" rx="4.3" ry="3.1" transform="rotate(-18 ${x} ${y})" stroke="${color}" fill="${den < 4 ? "#101513" : color}"/>`;
      if (p.alter) html += text(x - 9, y + 3, accidentalSign[p.alter], 11);
      if (duration?.modifier === "dotted") html += text(x + 8, y + 3, "•");
      if (duration?.modifier === "triplet") html += text(x, 25, 3, 9, gold);
    }
    const symbol = tabNoteSymbols(n);
    if (symbol) html += text(x, base - 5, symbol, 9, gold);
  }
  for (const r of rests)
    html += glyph(
      "rest" + (durationParts(r.duration)?.denominator ?? 4),
      xOf(r.tick) - 11,
      notation ? top : base + 20,
      22,
    );
  const v = tabBarCoverage(tab, bar),
    color = v.covered === v.expected && !v.overflow ? "#82b695" : "#ea766a";
  html +=
    line(32, height - 16, w - 6, height - 16, color, 1.5) +
    text(
      w / 2,
      height - 3,
      +(v.covered / tabBeatTicks(tab)).toFixed(2) + "/" + tab.beatsPerBar,
      10,
      color,
    );
  return {
    html: `<svg width="${w}" height="${height}" viewBox="0 0 ${w} ${height}">${html}<path class="needle" stroke="#ffda66" stroke-width="2"/></svg>`,
    positions,
    w,
    height,
    step,
    base,
    count,
    strings,
    at,
  };
}
