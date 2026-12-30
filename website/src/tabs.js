import { setIcon } from "/icons.js";
import * as M from "./tablature.js";
import * as E from "./tablature-editor.js";
import { scoreBars } from "./score-grid.js";
import { tablatureTrack, replaceTablatureTrack } from "./tablature-tracks.js";
import { TAB_DRUMS, drumPosition } from "./tablature-drums.js";
import { tablatureMusicXml, tabKeys, tabKeyName } from "./tablature-score.js";
import { keys, enterDigit, scoreModes } from "./layout.js";
import { chordCatalog } from "../chord-model.js";
import { system, neck, glyph } from "./staff.js";
import * as audio from "./tab-audio.js";
const root = document.querySelector(".sheet"),
  $ = (q) => root.querySelector(q),
  t = JSON.parse(root.dataset.words);
const paper = $("#paper"),
  pad = $("aside"),
  dialog = $("dialog"),
  menu = $("#menuTab"),
  tools = $(".toolsTab"),
  modes = $(".modesTab"),
  tempo = $(".playerTab input"),
  toggle = $("#padToggle"),
  start = $("#startTab");
const demo = () => ({ ...M.emptyTablature(), ...t.example });
const storage = "freetune.tabs.draft.v1",
  library = "freetune.tabs.saved.v1";
function read(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? fallback;
  } catch {
    return fallback;
  }
}
function save(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    notice(t.TabSaveFailed);
    return false;
  }
}
let score = M.normalizeTablature(read(storage, null)) || demo(),
  track = 0,
  mode = "combined",
  cursor = { tick: 0, string: 1 },
  grid = 12,
  duration = 12,
  previous,
  clipboard,
  playing = false,
  loop = false,
  click = false,
  sound = true,
  scale = 1,
  noticeTime;
const history = [],
  future = [],
  rows = new Map();
const tab = () => tablatureTrack(score, track),
  length = () => M.tablatureLength(score),
  size = () => M.tabBarTicks(score),
  bar = () => Math.floor(cursor.tick / size()),
  bars = () => scoreBars(score, length()),
  count = () => (tab().instrument === "bass" ? 4 : 6);
const selected = () =>
  tab().notes.find((n) => n.tick === cursor.tick && n.string === cursor.string);
const notesAt = (tick) => tab().notes.filter((n) => n.tick === tick);
function notice(message) {
  clearTimeout(noticeTime);
  $(".notice").textContent = message;
  noticeTime = setTimeout(() => ($(".notice").textContent = ""), 3400);
}
function label(b, text) {
  b.title = text;
  b.setAttribute("aria-label", text);
}
function bind(selector, title, fn) {
  const b = $(selector);
  label(b, title);
  b.onclick = fn;
  return b;
}
function btn(container, title, fn, icon, pressed) {
  const b = document.createElement("button");
  b.type = "button";
  label(b, title);
  if (Array.isArray(icon)) setIcon(b, ...icon);
  else b.textContent = icon ?? title;
  b.onclick = fn;
  if (pressed !== undefined) b.setAttribute("aria-pressed", pressed);
  container.append(b);
  return b;
}
function select(container, title, items, value, fn) {
  const s = document.createElement("select");
  label(s, title);
  for (const [v, n] of items) s.add(new Option(n, v));
  s.value = value;
  s.onchange = () => fn(s.value);
  container.append(s);
  return s;
}
let resumeTick = null,
  liveTick = 0,
  range;
function stop() {
  resumeTick = null;
  playing = false;
  audio.stop();
  setIcon(start, "play");
  label(start, t.TabPlay);
  $(".needleLive")?.removeAttribute("d");
  root.classList.remove("sounding");
}
function fail() {
  stop();
  notice(t.RhythmAudioError);
}
function preview(notes) {
  if (sound && notes.length) audio.preview(notes, tab()).catch(fail);
}
function apply(value, remember = true) {
  const valid = M.normalizeTablature(value);
  if (!valid) {
    notice(t.TabRestCollision);
    return false;
  }
  stop();
  if (
    range &&
    (score.beatUnit !== valid.beatUnit ||
      score.beatsPerBar !== valid.beatsPerBar ||
      score.barCount !== valid.barCount)
  )
    range = null;
  if (remember) {
    history.push(score);
    if (history.length > 80) history.shift();
    future.length = 0;
  }
  score = valid;
  if (range && range.end > length()) range = null;
  track = Math.min(track, score.tracks?.length ?? 0);
  cursor.string = Math.min(cursor.string, count() - 1);
  if (cursor.tick >= length()) cursor.tick = (bars() - 1) * size();
  save(storage, score);
  render();
  return true;
}
function commit(result) {
  if (!result.tab) {
    notice(t[result.error] || t.TabEditLimit);
    return false;
  }
  return apply(replaceTablatureTrack(score, track, result.tab));
}
function edit(note) {
  const part = tab(),
    old = selected();
  const withoutRest = {
    ...part,
    rests: part.rests?.filter((r) => r.tick !== note.tick),
  };
  if (commit(E.putTabNote(withoutRest, note, old))) {
    preview([note]);
    return true;
  }
}
function digit(n) {
  const time = Date.now(),
    fret = enterDigit(previous, cursor, n, time);
  if (edit({ ...selected(), ...cursor, fret, duration }))
    previous = { ...cursor, time, fret };
}
function remove() {
  const part = tab(),
    old = selected();
  commit({
    tab: {
      ...part,
      notes: part.notes.filter((n) => n !== old),
      rests: part.rests?.filter((n) => n.tick !== cursor.tick),
    },
  });
  previous = null;
}
function choose(tick, string, listen = true) {
  stop();
  previous = null;
  cursor = {
    tick: M.roundTabTick(Math.max(0, Math.min(length() - 0.001, tick))),
    string: Math.max(0, Math.min(count() - 1, string)),
  };
  duration = selected()?.duration ?? duration;
  render();
  if (listen && selected()) preview([selected()]);
}
function move(dx, dy) {
  const tick = M.roundTabTick(cursor.tick + grid * dx);
  if (tick >= length()) {
    if (!editBars("append")) return;
  }
  choose(tick, cursor.string + dy);
}
function editBars(op) {
  const b = bar(),
    total = bars(),
    parts = [score, ...(score.tracks ?? [])].map((_, i) =>
      tablatureTrack(score, i),
    );
  if (op === "copy") {
    clipboard = parts.map((p) => E.copyTabBar(p, b));
    notice(t.TabBarCopied);
    return;
  }
  const results = parts.map((p, i) => {
    switch (op) {
      case "append":
        return E.insertTabBar(p, total);
      case "insert":
        return E.insertTabBar(p, b);
      case "duplicate":
        return E.insertTabBar(
          p,
          b + 1,
          E.copyTabBar(p, b),
          undefined,
          "duplicate",
        );
      case "delete":
        return E.deleteTabBar(p, b);
      case "paste":
        return clipboard?.[i] ? E.pasteTabBar(p, b, clipboard[i]) : { tab: p };
    }
  });
  const bad = results.find((r) => !r.tab);
  if (bad) {
    notice(t[bad.error]);
    return false;
  }
  const target =
    op === "append"
      ? total
      : op === "duplicate"
        ? b + 1
        : op === "delete"
          ? Math.min(b, Math.max(0, total - 2))
          : b;
  if (!apply({ ...results[0].tab, tracks: results.slice(1).map((r) => r.tab) }))
    return false;
  choose(target * size(), cursor.string, false);
  return true;
}
function changeDuration(d) {
  duration = d;
  const n = selected(),
    r = tab().rests?.find((x) => x.tick === cursor.tick);
  if (n) edit({ ...n, duration });
  else if (r) commit(E.putTabRest(tab(), { tick: r.tick, duration }, r.tick));
  else render();
}
function show(title) {
  stop();
  $("dialog strong").textContent = title;
  menu.replaceChildren();
  if (!dialog.open) dialog.showModal();
}
function action(title, fn, selected) {
  return btn(menu, title, () => {
    dialog.close();
    fn();
  }, undefined, selected);
}
function barMenu() {
  show(t.TabBars);
  for (const [op, k] of Object.entries({
    append: "Append",
    insert: "Insert",
    duplicate: "Duplicate",
    copy: "Copy",
    paste: "Paste",
    delete: "Delete",
  }))
    action(t["Tab" + k + "Bar"], () => editBars(op)).disabled =
      op === "paste" && !clipboard;
}
function openTracks() {
  show(t.TabAddTrack);
  [score, ...(score.tracks ?? [])].forEach((_, i) => {
    const p = tablatureTrack(score, i),
      name =
        i +
        1 +
        " · " +
        (p.instrument === "bass"
          ? t.TabBass
          : p.instrument === "drums"
            ? t.MetronomeDrums
            : t.guitar);
    const row = document.createElement("div");
    menu.append(row);
    btn(
      row,
      name,
      () => {
        track = i;
        dialog.close();
        choose(cursor.tick, cursor.string, false);
      },
      name,
      i === track,
    );
    for (const [field, k, icon] of [
      ["muted", "TabMuteTrack", "M"],
      ["solo", "TabSoloTrack", "S"],
    ])
      btn(
        row,
        t[k].replace("{{track}}", name),
        () => {
          apply(replaceTablatureTrack(score, i, { ...p, [field]: !p[field] }));
          openTracks();
        },
        icon,
        !!p[field],
      );
    if (i)
      btn(
        row,
        t.Delete,
        () => {
          apply({
            ...score,
            tracks: score.tracks.filter((_, j) => j !== i - 1),
          });
          openTracks();
        },
        ["close"],
      );
  });
  for (const [instrument, name] of [
    [undefined, t.guitar],
    ["bass", t.TabBass],
    ["drums", t.MetronomeDrums],
  ])
    action("+ " + name, () => {
      const extra = {
        ...M.emptyTablature(score.tempo, score.beatsPerBar, score.beatUnit),
        barCount: bars(),
        instrument,
      };
      if (
        apply({
          ...score,
          version: 3,
          tracks: [...(score.tracks ?? []), extra],
        })
      ) {
        track = score.tracks.length;
        choose(0, 0, false);
      }
    });
}
function exportXml() {
  const xml = tablatureMusicXml(score, "FreeTune", true);
  const a = document.createElement("a");
  a.href = URL.createObjectURL(
    new Blob([xml], { type: "application/vnd.recordare.musicxml+xml" }),
  );
  a.download = "FreeTune.musicxml";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}
function importFile() {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = ".xml,.musicxml";
  input.onchange = async () => {
    const file = input.files[0];
    if (!file) return;
    if (file.size > 8 * 1024 * 1024) return notice(t.TabXmlTooLarge);
    try {
      const { importMusicXml } = await import("./tablature-musicxml-import.js");
      const { tab: loaded } = importMusicXml(await file.text(), file.name);
      if (
        loaded.grid?.some(
          (b) =>
            b.numerator !== loaded.beatsPerBar ||
            b.denominator !== loaded.beatUnit,
        )
      )
        return notice(t.TabXmlInvalid);
      track = 0;
      if (apply(loaded)) choose(0, 0, false);
    } catch (e) {
      notice(t[e.message] || t.TabXmlInvalid);
    }
  };
  input.click();
}
function practice() {
  show(t.TabLoopRange);
  const values = Array.from({ length: bars() }, (_, i) => [i + 1, i + 1]);
  const fields = [t.TabRangeFrom, t.TabRangeTo].map((title, i) => {
    const row = document.createElement("div");
    row.textContent = title;
    menu.append(row);
    return select(
      row,
      title,
      values,
      i
        ? range?.end / size() || bars()
        : range?.start / size() + 1 || bar() + 1,
      () => {},
    );
  });
  action(t.TabPlay, () => {
    const [from, to] = fields.map((f) => +f.value);
    if (from > to) return notice(t.TabInvalidRange);
    range = { start: (from - 1) * size(), end: to * size() };
    loop = true;
    $("#loop").setAttribute("aria-pressed", "true");
    choose(range.start, cursor.string, false);
    play();
  });
}
function actions() {
  show(t.TabActionsMenu);
  action(t.TabNew, () => {
    track = 0;
    apply(M.emptyTablature());
    choose(0, 5, false);
  });
  action(t.TabSave, () => {
    const name = prompt(t.TabSave, t.TabNewTitle)?.trim();
    if (!name) return;
    const list = read(library, []);
    list.unshift({ name, score });
    if (save(library, list)) notice(t.TabSaved);
  });
  action(t.TabOpen, () => {
    show(t.TabOpen);
    const list = read(library, []);
    if (!list.length) menu.textContent = t.TabNoSaved;
    list.forEach((item, i) => {
      const row = document.createElement("div");
      menu.append(row);
      btn(row, item.name, () => {
        dialog.close();
        track = 0;
        apply(item.score);
        choose(0, 0, false);
      });
      btn(
        row,
        t.Delete,
        () => {
          if (confirm(t.Delete + " " + item.name + "?")) {
            list.splice(i, 1);
            save(library, list);
            row.remove();
          }
        },
        ["close"],
      );
    });
  });
  action(t.TabImportXml, importFile);
  action(t.TabExportScore, exportXml);
  action(t.TabLoopRange, practice);
  action(t.TabBars, barMenu);
  action(t.TabAddTrack, openTracks);
  action(t.TabGrid, () => {
    show(t.TabGrid);
    for (const d of E.durationChoices)
      action("1/" + d, () => {
        grid = E.durationTicks(d);
        render();
      });
  });
  action(t.TabKeySignature, () => {
    show(t.TabKeySignature);
    for (const key of tabKeys)
      action(tabKeyName(key), () =>
        commit({ tab: { ...tab(), version: 3, keySignature: key } }),
      );
  });
  action(t.TabSoundOn, () => {
    sound = !sound;
  }, sound);
  action(t.TabMetronome, () => {
    click = !click;
    render();
  }, click);
  for (const [k, d] of [
    ["TabPracticeLarger", 0.25],
    ["TabPracticeSmaller", -0.25],
  ])
    action(t[k], () => {
      scale = Math.min(3, Math.max(1, scale + d));
      render();
    });
}
function marks() {
  show(t.TabKeypadMarks);
  const n = selected();
  for (const modifier of ["dotted", "triplet"])
    action(modifier === "dotted" ? t.TabDotted : t.TabTriplet, () =>
      changeDuration(
        E.durationTicks(E.durationParts(duration)?.denominator || 8, modifier),
      ),
    );
  action(t.TabAddRest, () => {
    const p = tab();
    commit(
      E.putTabRest(
        { ...p, notes: p.notes.filter((x) => x.tick !== cursor.tick) },
        { tick: cursor.tick, duration },
        cursor.tick,
      ),
    );
  });
  if (n) {
    for (const [mark, velocity] of Object.entries(M.TAB_DYNAMICS))
      action(mark, () => edit({ ...n, velocity }));
    for (const [k, v] of Object.entries(M.TAB_TECHNIQUES)) {
      const fx = n.techniques || [];
      action(
        v +
          " · " +
          (t["TabTechnique_" + k] || k),
        () => {
          const techniques = fx.includes(k)
            ? fx.filter((x) => x !== k)
            : [...fx, k];
          edit({
            ...n,
            techniques: techniques.length ? techniques : undefined,
          });
        },
        fx.includes(k),
      );
    }
  }
}
function chords() {
  show(t.TabScoreChords);
  for (const name of chordCatalog)
    action(name, () => {
      const frets = E.scoreChordFrets(
        name,
        count() === 4 ? M.BASS_TUNING : M.TAB_TUNING,
      );
      const notes = frets.flatMap((fret, string) =>
        fret === null ? [] : [{ tick: cursor.tick, string, fret, duration }],
      );
      if (commit(E.putScoreEvents(tab(), notes, name))) preview(notes);
    });
}
function keypad() {
  pad.replaceChildren();
  const drums = tab().instrument === "drums";
  if (drums)
    TAB_DRUMS.forEach((d, i) =>
      btn(
        pad,
        t[d.label],
        () => {
          const pos = drumPosition(i);
          cursor.string = pos.string;
          if (selected()?.fret === pos.fret) remove();
          else edit({ ...pos, tick: cursor.tick, duration });
        },
        d.short,
      ),
    );
  else
    for (const k of keys) {
      if (k === "delete") btn(pad, t.TabDeleteNote, remove, ["erase"]);
      else if (k === "next") btn(pad, t.TabNextPosition, () => move(1, 0), ["right"]);
      else btn(pad, String(k), () => digit(k));
    }
  btn(pad, t.TabPreviousPosition, () => move(-1, 0), ["left"]);
  btn(pad, t.TabPick_up, () => move(0, 1), ["higher"]);
  btn(pad, t.TabPick_down, () => move(0, -1), ["lower"]);
  btn(pad, t.TabKeypadMarks, marks, ["marks"]);
  if (drums) btn(pad, t.TabDeleteNote, remove, ["erase"]);
  if (!drums) btn(pad, t.TabScoreChords, chords, "Am");
  btn(pad, t.TabHideKeypad, () => showPad(false), ["next"]);
}
function showPad(open) {
  pad.hidden = !open;
  toggle.hidden = open;
  root.classList.toggle("padOpen", open);
  if (open) keypad();
  paintPaper();
}
function drawNeck(at) {
  const p = tab(),
    list = playing
      ? p.notes.filter((n) => n.tick <= at && at < M.tabPlaybackEnd(p, n))
      : notesAt(at);
  $("#neck").innerHTML =
    p.instrument === "drums"
      ? ""
      : neck(list, cursor.string, p.instrument === "bass");
}
function paintPaper(target = bar()) {
  const page = Math.floor(target / 12) * 12;

  const old = paper.scrollTop;
  paper.replaceChildren();
  rows.clear();
  const p = tab(),
    w = Math.max(295, paper.clientWidth - 4) * scale;
  function jump(b) {
    if (b >= 0 && b < bars()) choose(b * size(), cursor.string, false);
  }
  if (page) btn(paper, t.TabPreviousBar, () => jump(page - 1), ["higher", page]);
  for (let i = page; i < Math.min(bars(), page + 12); i++) {
    const data = system(p, i, mode, grid, cursor, w),
      box = document.createElement("div");
    box.className = "system";
    box.innerHTML = data.html;
    paper.append(box);
    rows.set(i, { ...data, box });
    box.onclick = (e) => {
      const rect = box.querySelector("svg").getBoundingClientRect(),
        x = e.clientX - rect.left,
        y = e.clientY - rect.top;
      if (y < 16) {
        choose(i * size(), cursor.string, false);
        barMenu();
        return;
      }
      const tick =
        data.positions[
          Math.max(
            0,
            Math.min(
              data.positions.length - 1,
              Math.floor((x - 42) / data.step),
            ),
          )
        ];
      const list = notesAt(tick);
      const string =
        data.strings && y >= data.base
          ? data.count - 1 - Math.floor((y - data.base) / 20)
          : (list[0]?.string ?? cursor.string);
      choose(tick, string);
      showPad(true);
      paper.focus({ preventScroll: true });
    };
  }
  if (page + 12 < bars())
    btn(paper, t.TabNextBar, () => jump(page + 12), ["lower", page + 13]);
  paper.scrollTop = old;
  reveal(target, cursor.tick);
}
function reveal(b, tick) {
  const r = rows.get(b);
  if (!r) return;
  const y = r.box.offsetTop;
  if (
    y < paper.scrollTop ||
    y + r.height > paper.scrollTop + paper.clientHeight
  )
    paper.scrollTop = y;
  const x = r.at(
    Math.max(
      0,
      r.positions.findLastIndex((v) => v <= tick),
    ),
  );
  if (
    x < r.box.scrollLeft + 14 ||
    x > r.box.scrollLeft + r.box.clientWidth - 14
  )
    r.box.scrollLeft = x - r.box.clientWidth / 2;
}
function render() {
  previous = null;
  tempo.value = score.tempo;
  $("#undo").disabled = !history.length;
  $("#redo").disabled = !future.length;
  setIcon($("#tracks"), "note", track + 1);
  modes.replaceChildren();
  for (const m of scoreModes)
    btn(
      modes,
      t[m.label],
      () => {
        mode = m.key;
        render();
      },
      t[m.label],
      m.key === mode,
    );
  select(
    modes,
    t.TabMeter,
    M.TAB_METERS.map((a) => [a.join("/"), a.join("/")]),
    [score.beatsPerBar, score.beatUnit].join("/"),
    (v) => {
      const res = E.changeTabMeter(score, ...v.split("/").map(Number));
      if (res.tab) apply(res.tab);
      else notice(t[res.error]);
    },
  );
  tools.replaceChildren();
  for (const d of E.durationChoices) {
    const b = btn(
      tools,
      "1/" + d,
      () => changeDuration(E.durationTicks(d)),
      "",
      E.durationParts(duration)?.denominator === d,
    );
    b.innerHTML = glyph("duration" + d);
  }
  btn(tools, t.TabKeypadMarks, marks, ["marks"]);
  btn(tools, t.TabBars, barMenu, ["bars"]);
  btn(tools, t.TabAppendBar, () => editBars("append"), ["plus"]);
  drawNeck(cursor.tick);
  paintPaper();
  if (!pad.hidden) keypad();
}
function play() {
  if (playing) {
    stop();
    resumeTick = liveTick;
    cursor.tick = Math.floor(liveTick / grid) * grid;
    render();
    return;
  }
  playing = true;
  setIcon(start, "pause");
  label(start, t.Pause);
  root.classList.add("sounding");
  showPad(false);
  let last = -1;
  liveTick = resumeTick ?? range?.start ?? cursor.tick;
  audio
    .run(
      score,
      liveTick,
      loop,
      click,
      (tick) => {
        liveTick = tick;
        const b = Math.floor(tick / size());
        if (!rows.has(b)) paintPaper(b);
        const r = rows.get(b),
          i = Math.max(
            0,
            r.positions.findLastIndex((x) => x <= tick),
          ),
          next = r.positions[i + 1] ?? (b + 1) * size();
        const x =
          r.at(i) +
          (r.step * (tick - r.positions[i])) / (next - r.positions[i]);
        const path = r.box.querySelector(".needle");
        if (last !== r.positions[i] || !path.classList.contains("needleLive")) {
          $(".needleLive")?.removeAttribute("d");
          $(".needleLive")?.classList.remove("needleLive");
          path.classList.add("needleLive");
          last = r.positions[i];
          for (const g of paper.querySelectorAll("[data-tick]"))
            g.classList.toggle("heard", +g.dataset.tick === last);
          drawNeck(tick);
          reveal(b, tick);
        }
        path.setAttribute("d", "M" + x + " 14V" + (r.height - 15));
      },
      () => {
        stop();
        render();
      },
      range?.end,
    )
    .catch(fail);
}
bind("#first", t.TabRewind, () => choose(0, cursor.string, false));
bind("#last", t.TabLastPosition, () =>
  choose((bars() - 1) * size(), cursor.string, false),
);
bind("#loop", t.TabLoopShort, () => {
  loop = !loop;
  if (!loop) range = null;
  $("#loop").setAttribute("aria-pressed", loop);
  if (playing) {
    stop();
    play();
  }
});
bind("#startTab", t.TabPlay, play);
bind("#actions", t.TabActionsMenu, actions);
bind("#tracks", t.TabAddTrack, openTracks);
bind("#undo", t.TabUndo, () => {
  if (history.length) {
    future.push(score);
    apply(history.pop(), false);
  }
});
bind("#redo", t.TabRedo, () => {
  if (future.length) {
    history.push(score);
    apply(future.pop(), false);
  }
});
bind("#full", t.TabFullView, () => {
  const expanded = root.classList.toggle("expanded");
  document.body.classList.toggle("tabExpanded", expanded);
  label($("#full"), expanded ? t.TabPracticeClose : t.TabFullView);
  setIcon($("#full"), expanded ? "shrink" : "expand");
});
setIcon(toggle, "prev", t.TabFret);
bind("#padToggle", t.TabShowKeypad, () => showPad(true));
tempo.onchange = () =>
  apply({
    ...score,
    tempo: Math.min(200, Math.max(40, Math.round(+tempo.value || 80))),
  });
root.addEventListener("keydown", (e) => {
  if (
    dialog.open ||
    e.target.matches("input,select") ||
    e.ctrlKey ||
    e.metaKey ||
    e.altKey
  )
    return;
  const arrows = {
    ArrowUp: [0, 1],
    ArrowDown: [0, -1],
    ArrowRight: [1, 0],
    ArrowLeft: [-1, 0],
  };
  if (arrows[e.key]) move(...arrows[e.key]);
  else if (e.key === "Escape" && root.classList.contains("expanded"))
    $("#full").click();
  else if (/^\d$/.test(e.key) && tab().instrument !== "drums") digit(+e.key);
  else if (["Backspace", "Delete"].includes(e.key)) remove();
  else return;
  e.preventDefault();
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden) stop();
});
addEventListener("pagehide", stop);
render();
new ResizeObserver(() => paintPaper()).observe(paper);
