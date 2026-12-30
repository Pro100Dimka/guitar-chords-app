import { setIcon } from "/icons.js";
import {
  normalizeMetronome,
  metronomeBeatMs,
  metronomeAccentBeats,
  clickPulse,
  tempoAtWeight,
  weightPosition,
  clampBpm,
  yamahaPattern,
  yamahaHitMask,
} from "./model.js";
import rates from "./rates.js";
const $ = (q) => document.querySelector(".metro " + q),
  root = document.querySelector(".metro"),
  run = $("#run"),
  rod = $("#rod"),
  weight = $("#weight"),
  volume = $("input[type=range]"),
  number = $("input[type=number]"),
  segments = $("#segments"),
  vibrate = $("#vibrate"),
  pads = [...root.querySelectorAll("ellipse")];
const key = "freetune.metro";
let saved;
try {
  saved = JSON.parse(localStorage.getItem(key));
} catch {}
const s = normalizeMetronome(saved);
// The shared mobile model only stores the first four accent positions.
function beatsForMeter() {
  return Array.from({ length: parseInt(s.meter, 10) }, (_, i) => i + 1);
}
if (Array.isArray(saved?.accentBeats)) {
  const beats = beatsForMeter().filter(n => saved.accentBeats.includes(n));
  if (!saved.accentBeats.length) s.accent = false;
  s.accentBeats = beats.length ? beats : [1];
}
let ctx,
  bus,
  playing = false,
  generation = 0,
  timer,
  frame,
  start,
  period,
  cycle,
  events = [],
  next,
  bar,
  drag;
const cache = new Map(),
  voices = new Set(),
  flashes = [];
const drums = () => s.sound === "drums";
function render() {
  root.classList.toggle("drums", drums());
  for (const id of ["meter", "sound", "groove"]) $("#" + id).value = s[id];
  setIcon($("#accent b"), s.accent ? "check" : "minus");
  $("#accent").setAttribute("aria-pressed", s.accent);
  vibrate.disabled = !navigator.vibrate;
  vibrate.setAttribute("aria-pressed", s.vibration && !vibrate.disabled);
  volume.value = s.volume * 100;
  number.value = s.bpm;
  weight.style.top = ((weightPosition(s.bpm) - 23) / 393) * 100 + "%";
  weight.setAttribute("aria-valuenow", s.bpm);
  $("output").textContent = s.bpm + " BPM";
  const beats = beatsForMeter();
  if (segments.children.length !== beats.length) {
    segments.replaceChildren(...beats.map(n => {
      const btn = document.createElement("button");
      btn.textContent = n;
      btn.onclick = () => toggleBeat(n);
      return btn;
    }));
    segments.style.setProperty("--beats", beats.length);
    segments.classList.toggle("many", beats.length > 6);
    segments.classList.toggle("split", beats.length > 9);
  }
  const accents = metronomeAccentBeats(s);
  [...segments.children].forEach((el, i) =>
    el.setAttribute("aria-pressed", s.accent && accents.includes(i + 1)),
  );
  if (drums()) {
    const pattern = yamahaPattern(s.groove, s.meter);
    $(".grooves svg").innerHTML = pattern.hits
      .filter(([pos]) => pos < 8)
      .map(
        ([pos, k]) =>
          '<rect x="' +
          pos * 40 +
          '" y="' +
          ({ 1: 21, 2: 11 }[yamahaHitMask(k)] || 1) +
          '" width="8" height="7" rx="2"/>',
      )
      .join("");
  }
  run.setAttribute(
    "aria-label",
    playing ? run.dataset.stop : run.dataset.start,
  );
  setIcon(run, playing ? "stop" : "play");
}
function change(patch, restart = true) {
  Object.assign(s, patch);
  if (patch.meter && s.accentBeats) {
    const kept = beatsForMeter().filter(n => s.accentBeats.includes(n));
    s.accentBeats = kept.length ? kept : [1];
  }
  try {
    localStorage.setItem(key, JSON.stringify(s));
  } catch {}
  if (bus) bus.gain.value = s.volume;
  if (playing && restart) begin();
  else render();
}
async function load(name) {
  if (cache.has(name)) return;
  const pcm = rates[name],
    res = await fetch(new URL(name + (pcm ? ".pcm" : ".wav"), import.meta.url));
  if (!res.ok) throw Error(name);
  const data = await res.arrayBuffer();
  if (!pcm) {
    cache.set(name, await ctx.decodeAudioData(data));
    return;
  }
  const samples = new Int16Array(data),
    b = ctx.createBuffer(1, samples.length, pcm);
  b.copyToChannel(
    Float32Array.from(samples, (x) => x / 32768),
    0,
  );
  cache.set(name, b);
}
function stop() {
  generation++;
  playing = false;
  clearInterval(timer);
  cancelAnimationFrame(frame);
  for (const v of voices) v.stop();
  voices.clear();
  flashes.length = 0;
  rod.style.transform = "";
  $("#lamp").style.opacity = 0;
  for (const el of [...segments.children, ...pads])
    el.classList.remove("flash");
  render();
}
async function begin() {
  stop();
  const id = generation;
  playing = true;
  render();
  $("[role=alert]").hidden = true;
  try {
    if (!ctx) {
      ctx = new AudioContext();
      bus = ctx.createGain();
      bus.connect(ctx.destination);
    }
    bus.gain.value = s.volume;
    await ctx.resume();
    if (id !== generation) return;
    period = metronomeBeatMs(s) / 1000;
    const beats = parseInt(s.meter);
    cycle = beats;
    events = [];
    if (drums()) {
      const p = yamahaPattern(s.groove, s.meter);
      cycle = p.beats;
      events = p.hits.map(([pos, name, gain]) => ({
        pos,
        name,
        gain:
          gain * 0.45 * (s.accent && Math.floor(pos) % beats !== 0 ? 0.85 : 1),
        mask: yamahaHitMask(name),
      }));
    }
    for (let pos = 0; pos < cycle; pos++) {
      const { kind, gain } = clickPulse(s, pos, beats);
      events.push({
        pos,
        beat: pos % beats,
        name: drums() ? null : s.sound + kind,
        gain: gain * (s.sound === "wood" && kind === 1 ? 0.76 : 1),
      });
    }
    events.sort((a, b) => a.pos - b.pos);
    await Promise.all(
      [...new Set(events.map((e) => e.name).filter(Boolean))].map(load),
    );
    if (id !== generation) return;
    start = ctx.currentTime + 0.04;
    next = bar = 0;
    schedule();
    timer = setInterval(schedule, 25);
    animate();
  } catch (err) {
    if (id === generation) {
      stop();
      $("[role=alert]").hidden = false;
      console.error(err);
    }
  }
}
// Use the Web Audio clock for notes and visuals. The timer only fills the queue.
function schedule() {
  const now = ctx.currentTime;
  while (true) {
    const e = events[next],
      time = start + (bar * cycle + e.pos) * period;
    if (time > now + 0.12) return;
    if (time >= now - 0.01) {
      flashes.push({ ...e, time });
      if (e.name) {
        const v = ctx.createBufferSource(),
          amp = ctx.createGain();
        v.buffer = cache.get(e.name);
        amp.gain.value = e.gain;
        v.connect(amp).connect(bus);
        voices.add(v);
        v.onended = () => voices.delete(v);
        v.start(time);
      }
    }
    if (++next === events.length) {
      next = 0;
      bar++;
    }
  }
}
function flash(el) {
  if (!el) return;
  el.classList.remove("flash");
  el.getBoundingClientRect();
  el.classList.add("flash");
}
function animate() {
  const now = ctx.currentTime,
    phase = Math.max(0, (now - start) / period);
  rod.style.transform =
    "rotate(" + (drag ? 0 : 10 * Math.sin(Math.PI * phase)) + "deg)";
  $("#lamp").style.opacity =
    now < start ? 0 : Math.max(0, 1 - (phase % 1) * period * 7);
  while (flashes.length && flashes[0].time <= now) {
    const e = flashes.shift();
    if (e.mask) flash(pads[Math.log2(e.mask)]);
    else {
      flash(segments.children[e.beat]);
      if (s.vibration) navigator.vibrate?.(25);
    }
  }
  frame = requestAnimationFrame(animate);
}
run.onclick = () => (playing ? stop() : begin());
for (const id of ["meter", "sound", "groove"])
  $("#" + id).onchange = (e) => change({ [id]: e.target.value });
$("#accent").onclick = () => change({ accent: !s.accent });
vibrate.onclick = () => change({ vibration: !s.vibration }, false);
volume.oninput = () => change({ volume: volume.value / 100 }, false);
function toggleBeat(n) {
  const current = s.accent ? metronomeAccentBeats(s) : [];
  const beats = current.includes(n) ? current.filter(b => b !== n) : [...current, n];
  change({ accent: !!beats.length, accentBeats: beats.length ? beats : [1] });
}
const tempo = (n) => change({ bpm: clampBpm(n) });
number.onchange = () => tempo(+number.value || s.bpm);
weight.onpointerdown = (e) => {
  weight.setPointerCapture(e.pointerId);
  drag = { y: e.clientY, pos: weightPosition(s.bpm) };
  weight.classList.add("drag");
};
weight.onpointermove = (e) => {
  if (drag) {
    const y = drag.pos + ((e.clientY - drag.y) * 529) / $(".face").clientWidth;
    const bpm = tempoAtWeight(y);
    weight.style.top = ((weightPosition(bpm) - 23) / 393) * 100 + "%";
    $("output").textContent = bpm + " BPM";
    drag.bpm = bpm;
  }
};
weight.onlostpointercapture = () => {
  const value = drag?.bpm;
  drag = null;
  weight.classList.remove("drag");
  if (value) tempo(value);
};
weight.onkeydown = (e) => {
  const step = { ArrowDown: 1, ArrowUp: -1, ArrowLeft: -1, ArrowRight: 1 }[
    e.key
  ];
  if (step) {
    e.preventDefault();
    tempo(s.bpm + step);
  }
};
let taps = [];
$("#tap").onclick = () => {
  const now = performance.now();
  if (now - taps.at(-1) > 2100) taps = [];
  taps.push(now);
  taps = taps.slice(-6);
  if (taps.length > 1) tempo((60000 * (taps.length - 1)) / (now - taps[0]));
};
document.addEventListener("visibilitychange", () => {
  if (document.hidden) stop();
});
addEventListener("pagehide", stop);
render();
