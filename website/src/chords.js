import { setIcon } from "/icons.js";
import palette, {
  initial,
  selectedChordShape,
  chordShapeOptions,
  chordCatalog,
  geometry,
  scaleModeLabels,
  scaleChordChoices,
  fitMeasuresToScale,
  chordRoot,
  measurePosition,
  reorderChords,
  guitarMidi,
  playChordLayout,
} from "./chord-model.js";
import { meters, clampBpm } from "./metro/model.js";
import { metal } from "./dial.js";
import { guitarLayout } from "./tuner-assets/guitar-layout.js";
import { sweepStrings } from "./tuner-assets/string-touch.js";
import instrument from "./tuner-assets/instrument.js";
const root = document.querySelector(".chords"),
  t = JSON.parse(root.dataset.labels),
  $ = (q) => root.querySelector(q),
  stage = $(".guitar"),
  canvas = $("canvas"),
  c = canvas.getContext("2d"),
  rail = $("#measures"),
  dialog = $("dialog"),
  picker = $("#picker"),
  meter = $("#timeSig"),
  bpm = $(".tempo input"),
  auto = $("#auto"),
  take = $("#take");
const exercise = document.body.dataset.exercise?.split(" ");
let measures = exercise?.length && exercise.every(name => chordCatalog.includes(name))
    ? exercise.map(name => [name]) : initial,
  index = 0,
  part = 0,
  mode = "",
  frame,
  shape,
  variants,
  anim,
  ctx,
  bus,
  rec,
  recordingUrl,
  clock,
  click = false,
  version = 0;
const shapes = new Map(),
  voices = new Map(),
  buffers = new Map(),
  vibration = [],
  name = () => measures[index][part];
for (const [key, value] of Object.entries(palette.playPanel))
  root.style.setProperty("--ch-" + key, value);
function button(parent, text, fn, label = text) {
  const b = document.createElement("button");
  if (text === null) setIcon(b, "close");
  else b.textContent = text;
  b.onclick = fn;
  b.setAttribute("aria-label", label);
  parent.append(b);
  return b;
}
function diagram(frets, selected, compact = false) {
  const {
    start,
    fretCount,
    bottom,
    viewLeft,
    viewTop,
    viewWidth,
    viewHeight,
    height,
  } = geometry(
    frets,
    compact,
    compact ? playChordLayout($(".badge").clientWidth).diagramWidth : 104,
  );
  const { accent, ink, muted } = palette.glass,
    color = selected ? accent : ink,
    line = selected ? accent : muted;
  let html = `<svg viewBox="${viewLeft} ${viewTop} ${viewWidth} ${viewHeight}" style="height:${height}px;fill:${color}" fill="${color}" text-anchor="middle">`;
  for (let i = 0; i <= fretCount; i++)
    html += `<path d="M28 ${30 + i * 24}h100" stroke="${line}" stroke-width="${!i && start === 1 ? 3 : 1}"/>`;
  frets.forEach((f, i) => {
    const x = 28 + 20 * i;
    html +=
      `<path d="M${x} 30V${bottom}" stroke="${line}"/>` +
      (f
        ? `<circle cx="${x}" cy="${42 + (f - start) * 24}" r="7"/>`
        : f === null
          ? `<path stroke="#ff997b" stroke-width="2.4" d="M${x-4} 11l8 8m0-8-8 8"/>`
          : `<circle cx="${x}" cy="15" r="4" fill="none" stroke="${color}" stroke-width="1.5"/>`) +
      `<text x="${x}" y="${bottom + 22}" font-size="10" fill="${muted}">${"EADGBe"[i]}</text>`;
  });
  return (
    html +
    (start > 1 ? `<text x="6" y="47" font-size="12">${start}</text>` : "") +
    "</svg>"
  );
}
function showShape() {
  shape = selectedChordShape(name(), shapes.get(name()));
  variants = chordShapeOptions(name(), shape.index);
  $("#shape").innerHTML = diagram(shape.frets, true, true);
  $("#back").disabled = $("#forward").disabled = variants.length < 2;
  shape.frets.forEach((f, i) => {
    const b = keys[i];
    b.disabled = f === null;
    b.setAttribute(
      "aria-label",
      t.strings[1] +
        " " +
        (6 - i) +
        " · " +
        (f === null ? t.strings[3] : f ? t.strings[0] + " " + f : t.strings[2]),
    );
  });
}
function swap(option) {
  shapes.set(name(), option.index);
  showShape();
  strum();
}
for (const [sel, d] of [
  ["#back", -1],
  ["#forward", 1],
])
  $(sel).onclick = () =>
    swap(
      variants[
        (variants.findIndex((o) => o.index === shape.index) +
          d +
          variants.length) %
          variants.length
      ],
    );
function open(title) {
  stop();
  $("dialog strong").textContent = title;
  picker.replaceChildren();
  if (!dialog.open) dialog.showModal();
}
$("#shape").onclick = () => {
  open(name() + " · " + t.Fingering);
  const hint = document.createElement("p");
  hint.textContent = t.FingeringHint;
  picker.append(hint);
  for (const o of variants) {
    const b = button(
      picker,
      o.label,
      () => {
        dialog.close();
        swap(o);
      },
      o.label + " " + o.frets.map((f) => f ?? "×").join(" "),
    );
    b.insertAdjacentHTML(
      "beforeend",
      diagram(o.frets, o.index === shape.index),
    );
  }
};
function choices() {
  return scaleChordChoices(
    mode ? { mode, root: chordRoot(measures[0][0]) } : null,
    chordCatalog,
  );
}
function choose(action) {
  open(action === "add" ? t.AddChord : t.ChangeChord);
  const select = document.createElement("select");
  select.setAttribute("aria-label", t.PlayChooseScale);
  select.add(new Option(mode ? t.PlayClearScale : t.PlayChooseScale, ""));
  for (const [value, k] of Object.entries(scaleModeLabels))
    select.add(new Option(chordRoot(measures[0][0]) + " · " + t[k], value));
  select.value = mode;
  picker.append(select);
  select.onchange = () => {
    mode = select.value;
    if (mode) measures = fitMeasuresToScale(measures, choices());
    render();
    choose(action);
  };
  if (action === "edit" && measures[index].length < 4)
    setIcon(button(picker, t.SplitChordMeasure, () => choose("split")), "plus", t.SplitChordMeasure);
  for (const chord of choices()) {
    const b = button(picker, chord, () => {
      if (action === "add") {
        index = measures.length;
        part = 0;
        measures.push([chord]);
      } else if (action === "split") {
        part = measures[index].length;
        measures[index].push(chord);
      } else {
        measures[index][part] = chord;
        if (mode) measures = fitMeasuresToScale(measures, choices());
      }
      dialog.close();
      render();
      strum();
    });
    b.setAttribute("aria-pressed", action === "edit" && name() === chord);
  }
}
$("#add").onclick = () => choose("add");
function move(from, to) {
  const r = reorderChords(measures, index, null, from, to);
  if (r.chords[0] !== measures[0]) mode = "";
  measures = r.chords;
  index = r.selected;
  stop();
  render();
}
function render() {
  rail.replaceChildren();
  measures.forEach((m, i) => {
    const group = document.createElement("div");
    rail.append(group);
    group.draggable = true;
    // Long press to reorder on touch screens, leaving ordinary swipes for scrolling.
    let hold,
      dragging = false;
    group.ontouchstart = () => {
      hold = setTimeout(() => {
        stop();
        dragging = true;
        group.style.opacity = ".55";
      }, 420);
    };
    group.ontouchmove = (e) => {
      clearTimeout(hold);
      if (dragging) e.preventDefault();
    };
    group.ontouchcancel = () => {
      clearTimeout(hold);
      dragging = false;
      group.style.opacity = "";
    };
    group.ontouchend = (e) => {
      clearTimeout(hold);
      if (!dragging) return;
      e.preventDefault();
      const point = e.changedTouches[0];
      const dest = document
        .elementFromPoint(point.clientX, point.clientY)
        ?.closest("#measures>div");
      group.ontouchcancel();
      if (dest) move(i, [...rail.children].indexOf(dest));
    };
    group.ondragstart = (e) => e.dataTransfer.setData("text/plain", String(i));
    group.ondragover = (e) => e.preventDefault();
    group.ondrop = (e) => {
      e.preventDefault();
      const from = e.dataTransfer.getData("text/plain");
      if (/^\d+$/.test(from)) move(+from, i);
    };
    m.forEach((chord, j) => {
      const cell = document.createElement("div");
      group.append(cell);
      const selected = index === i && part === j;
      const b = button(cell, chord, () => {
        if (selected) return choose("edit");
        stop();
        index = i;
        part = j;
        render();
        strum();
      });
      b.setAttribute("aria-pressed", selected);
      b.onkeydown = (e) => {
        if (e.altKey && ["ArrowLeft", "ArrowRight"].includes(e.key))
          move(i, i + (e.key === "ArrowLeft" ? -1 : 1));
      };
      if (measures.length > 1 || m.length > 1)
        button(
          cell,
          null,
          () => {
            stop();
            if (i === index && j < part) part--;
            m.splice(j, 1);
            if (!m.length) {
              measures.splice(i, 1);
              if (i < index) index--;
            }
            index = Math.min(index, measures.length - 1);
            part = Math.min(measures[index].length - 1, part);
            if (i === 0) mode = "";
            render();
          },
          t.Delete + " " + chord,
        );
    });
  });
  $("#add").disabled = measures.length >= 24;
  const expand = $("#expand");
  const expanded = rail.classList.contains("wrapMeasures");
  // Measure the available row including the space released by the expander.
  if (!expanded) expand.hidden = true;
  expand.hidden = !expanded && rail.scrollWidth <= rail.clientWidth;
  const current = rail.querySelector("[aria-pressed=true]").parentElement;
  if (
    current.offsetLeft < rail.scrollLeft ||
    current.offsetLeft + current.offsetWidth >
      rail.scrollLeft + rail.clientWidth
  )
    rail.scrollLeft = current.offsetLeft;
  stage.style.setProperty("--edge", $(".dock").offsetHeight + 20 + "px");
  showShape();
}
$("#expand").onclick = () => {
  const expanded = rail.classList.toggle("wrapMeasures");
  setIcon($("#expand"), expanded ? "up" : "down");
  $("#expand").setAttribute(
    "aria-label",
    expanded ? t.PlayCollapseChords : t.PlayExpandChords,
  );
  render();
};
$("#expand").setAttribute("aria-label", t.PlayExpandChords);
function audio() {
  if (!ctx) {
    ctx = new AudioContext();
    bus = ctx.createGain();
    bus.gain.value = 0.6;
    bus.connect(ctx.destination);
  }
  if (ctx.state !== "running") ctx.resume();
}
async function sample(i) {
  if (!buffers.has(i))
    buffers.set(
      i,
      (async () => {
        const r = await fetch(
          typeof i === "string"
            ? "/metro/" + i + ".wav"
            : "/tuner-assets/" + i + ".pcm",
        );
        if (!r.ok) throw Error("Sample unavailable");
        const data = await r.arrayBuffer();
        if (typeof i === "string") return ctx.decodeAudioData(data);
        const pcm = new Int16Array(data),
          b = ctx.createBuffer(1, pcm.length, 22050);
        b.copyToChannel(
          Float32Array.from(pcm, (v) => v / 32768),
          0,
        );
        return b;
      })(),
    );
  try {
    return await buffers.get(i);
  } catch (e) {
    buffers.delete(i);
    throw e;
  }
}
function play(i, f, buffer, time, strength = 1) {
  const v = ctx.createBufferSource(),
    gain = ctx.createGain();
  v.buffer = buffer;
  if (typeof i === "number") {
    const previous = voices.get(i);
    if (previous) {
      previous.gain.gain.setTargetAtTime(0, time, 0.012);
      previous.v.stop(time + 0.08);
    }
    voices.set(i, { v, gain });
    v.playbackRate.value =
      (440 * 2 ** ((guitarMidi[i] + f - 69) / 12)) /
      instrument.refs[i].frequency;
    vibration[i] = performance.now() + (time - ctx.currentTime) * 1000;
    if (!anim) anim = requestAnimationFrame(draw);
  }
  gain.gain.value = strength;
  v.connect(gain).connect(bus);
  v.start(time);
}
async function strike(hits, delay = 0.013) {
  audio();
  const id = version,
    frets = shape.frets;
  const valid = hits.filter((h) => frets[h.index] !== null);
  const samples = await Promise.all(valid.map((h) => sample(h.index)));
  if (id !== version) return;
  const start = ctx.currentTime + 0.005;
  valid.forEach(({ index: i, strength }, k) =>
    play(i, frets[i], samples[k], start + k * delay, strength),
  );
}
function strum() {
  return strike(
    keys.map((_, index) => ({ index })),
    0.036,
  );
}
$("#listen").onclick = strum;
const keys = Array.from({ length: 6 }, (_, index) =>
  button($("#strings"), "", () => strike([{ index }])),
);
function draw(now) {
  anim = 0;
  c.clearRect(0, 0, canvas.width, canvas.height);
  keys.forEach((_, i) => {
    const age = now - vibration[i];
    const active = age < 1400;
    metal(
      c,
      frame,
      i,
      active && age > 0 ? 12 * Math.exp(-age / 350) * Math.sin(age * 0.035) : 0,
    );
    if (active && !anim) anim = requestAnimationFrame(draw);
  });
}
function resize() {
  const w = stage.clientWidth,
    h = stage.clientHeight,
    dpr = Math.min(devicePixelRatio, 3);
  frame = guitarLayout(w, h, +$("#zoom").value);
  $("#zoom").max = frame.maximumZoom;
  $(".zoom small").textContent = Math.round(frame.zoom * 100) + "%";
  for (const [k, v] of Object.entries(frame.artwork))
    $("img").style[k] = v + "px";
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  keys.forEach(
    (b, i) =>
      (b.style.left = frame.stringLeft + (frame.stringWidth * i) / 5 + "px"),
  );
  cancelAnimationFrame(anim);
  draw(performance.now());
  render();
}
$(".zoom").onclick = () => ($("#zoom").hidden = !$("#zoom").hidden);
$("#zoom").oninput = resize;
const fingers = new Map();
function point(e) {
  return (
    ((e.clientX - canvas.getBoundingClientRect().left - frame.stringLeft) * 5) /
    frame.stringWidth
  );
}
canvas.onpointerdown = (e) => {
  if (e.offsetY > frame.stringBottom) return;
  canvas.setPointerCapture(e.pointerId);
  const x = point(e),
    i = Math.round(x);
  fingers.set(e.pointerId, { x, time: e.timeStamp, last: i });
  if (i >= 0 && i < 6) strike([{ index: i }]);
  else audio();
};
canvas.onpointermove = (e) => {
  const p = fingers.get(e.pointerId);
  if (!p) return;
  const x = point(e),
    hits = sweepStrings(
      p.x,
      x,
      frame.stringWidth / 5,
      e.timeStamp - p.time,
      0,
      shape.frets,
    ).filter((h) => h.index !== p.last);
  if (hits.length) {
    strike(hits);
    p.last = hits.at(-1).index;
  }
  p.x = x;
  p.time = e.timeStamp;
};
canvas.onlostpointercapture = (e) => fingers.delete(e.pointerId);
for (const m of meters) meter.add(new Option(m, m));
meter.value = "4/4";
function stop() {
  clearInterval(clock);
  clock = null;
  setIcon(auto, "play");
  auto.setAttribute("aria-label", t.AutoChords);
}
function start() {
  audio();
  setIcon(auto, "pause");
  auto.setAttribute("aria-label", t.Pause);
  const origin = ctx.currentTime + 0.05,
    first = index,
    duration = 60 / clampBpm(+bpm.value || 80),
    beats = parseInt(meter.value);
  let next = 0;
  function tick() {
    const time = ctx.currentTime;
    if (click && origin + next * duration < time + 0.08) {
      const at = origin + next * duration,
        key = next % beats ? "click1" : "click2";
      const id = clock;
      sample(key).then((b) => {
        if (clock === id) play(key, 0, b, Math.max(at, ctx.currentTime));
      });
    }
    if (origin + next * duration < time + 0.08) next++;
    const pos = measurePosition(
      measures,
      first,
      Math.max(0, (time - origin) / duration),
      beats,
    );
    if (index !== pos.index || part !== pos.part) {
      index = pos.index;
      part = pos.part;
      render();
    }
  }
  clock = setInterval(tick, 16);
  tick();
}
auto.onclick = () => (clock ? stop() : start());
$("#clicker").onclick = (e) => {
  click = !click;
  e.currentTarget.setAttribute("aria-pressed", click);
};
function tempo(v) {
  bpm.value = clampBpm(v || 80);
  if (clock) {
    stop();
    start();
  }
}
bpm.onchange = meter.onchange = () => tempo(+bpm.value);
$("#slower").onclick = () => tempo(+bpm.value - 1);
$("#faster").onclick = () => tempo(+bpm.value + 1);
take.hidden = !window.MediaRecorder;
take.onclick = () => {
  if (rec?.state === "recording") {
    rec.stop();
    return;
  }
  audio();
  const dest = ctx.createMediaStreamDestination();
  bus.connect(dest);
  const chunks = [];
  rec = new MediaRecorder(dest.stream);
  rec.ondataavailable = (e) => chunks.push(e.data);
  rec.onstop = () => {
    bus.disconnect(dest);
    dest.stream.getTracks().forEach((x) => x.stop());
    if (recordingUrl) URL.revokeObjectURL(recordingUrl);
    recordingUrl = URL.createObjectURL(
      new Blob(chunks, { type: chunks[0]?.type }),
    );
    $("audio").src = recordingUrl;
    $("audio").hidden = false;
    setIcon(take, "record");
    take.classList.remove("recording");
    take.setAttribute("aria-label", t.PlayRecordAudio);
  };
  rec.start();
  setIcon(take, "stop");
  take.classList.add("recording");
  take.setAttribute("aria-label", t.MetronomeStop);
};
function pause() {
  version++;
  stop();
  if (rec?.state === "recording") rec.stop();
  $("audio").pause();
  for (const { v } of voices.values()) v.stop();
  voices.clear();
  ctx?.suspend();
}
document.addEventListener("visibilitychange", () => {
  if (document.hidden) pause();
});
addEventListener("pagehide", pause);
stop();
resize();
new ResizeObserver(resize).observe(stage);
