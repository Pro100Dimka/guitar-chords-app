import { icon } from "/icons.js";
import instrument from "./tuner-assets/instrument.js";
import {
  guitarLayout,
  guitarStringSpan,
} from "./tuner-assets/guitar-layout.js";
import {
  guitarTunings,
  noteNames,
  noteLabel,
  standardTuning,
} from "./tuner-assets/tunings.js";
import {
  stringReleaseDistance,
  stringAttackStrength,
  stringSweepStrength,
} from "./tuner-assets/string-touch.js";
import {
  calibratedNote,
  signalLevels,
} from "./tuner-assets/chromatic-signal.js";
import { chromaticLayout } from "./tuner-assets/chromatic-layout.js";
import { pitch, stringCents } from "./pitch.js";
import { dial, metal, clamp } from "./dial.js";
const $ = (s) => document.querySelector(s),
  root = $(".instrument"),
  t = JSON.parse(root.dataset.strings);
const stage = $(".stage"),
  canvas = $(".stage canvas"),
  c = canvas.getContext("2d"),
  mic = $("#mic"),
  micLabel = $("#mic span"),
  status = $(".micbar [role=status]"),
  sheet = $("dialog"),
  options = $("#options");
const { panel, refs } = instrument;
for (const [name, color] of Object.entries({
  surface: panel.background,
  gold: panel.accent,
  bright: panel.highlight,
  ink: instrument.ink,
  tuned: instrument.tuned,
  label: instrument.label,
  muted: instrument.muted,
}))
  root.style.setProperty("--" + name, color);
const pref = {
  tuning: "standard",
  custom: standardTuning,
  sound: true,
  auto: true,
  index: 0,
  a4: 440,
  spectrum: false,
};
const storageKey = "freetune.tuner.v1";
try {
  const saved = JSON.parse(localStorage.getItem(storageKey));
  if (
    saved &&
    (Object.hasOwn(guitarTunings, saved.tuning) || saved.tuning === "custom") &&
    saved.custom?.length === 6 &&
    saved.custom.every((n) => Number.isInteger(n) && n >= 28 && n <= 88) &&
    Number.isInteger(saved.index) &&
    saved.index >= 0 &&
    saved.index < 6 &&
    saved.a4 >= 400 &&
    saved.a4 <= 480
  )
    Object.assign(pref, saved);
} catch {}
const preset = document.body.dataset.preset;
if (Object.hasOwn(guitarTunings, preset)) {
  Object.assign(pref, { tuning: preset, auto: true, index: 0 });
}
let outsideSince = 0;
let chromatic = false,
  octave = null,
  refNote = 9,
  frame,
  boxTop,
  face,
  reading = null,
  levels = [],
  rotation = 0,
  progress = 0,
  confirmed = false,
  since = 0,
  previous = 0,
  drag,
  drawId = 0,
  stream,
  context,
  source,
  timer,
  request = 0,
  voice,
  previewId = 0,
  ignoreUntil = 0,
  referencePlaying = false;
const vibrate = Array(6).fill(null),
  reduced = matchMedia("(prefers-reduced-motion: reduce)");
const strings = () =>
  pref.tuning === "custom" ? pref.custom : guitarTunings[pref.tuning].notes;
const hz = (midi, ref = 440) => ref * 2 ** ((midi - 69) / 12);
function button(parent, label, action, selected) {
  const b = document.createElement("button");
  b.textContent = label;
  b.onclick = action;
  if (selected !== undefined) b.setAttribute("aria-pressed", selected);
  parent.append(b);
  return b;
}
function reset() {
  reading = null;
  progress = since = previous = 0;
  confirmed = false;
  levels = [];
  status.textContent = stream ? t.mic[2] : "";
  paint();
}
function haltVoice() {
  previewId++;
  voice?.stop();
  voice = null;
  ignoreUntil = 0;
  vibrate.fill(null);
  if (referencePlaying) {
    referencePlaying = false;
    actions();
  }
}
function update(changes) {
  haltVoice();
  Object.assign(pref, changes);
  try {
    if (!preset) localStorage.setItem(storageKey, JSON.stringify(pref));
  } catch {}
  reset();
  actions();
  resize();
}
function audio() {
  context ??= new AudioContext();
  if (context.state !== "running") context.resume().catch(() => {});
  return context;
}
const bank = new Map();
async function sample(index) {
  if (bank.has(index)) return bank.get(index);
  const pending = (async () => {
    const response = await fetch(
      "/tuner-assets/" + (index === -1 ? "success.flac" : index + ".pcm"),
    );
    if (!response.ok) throw Error("Unavailable recording");
    const data = await response.arrayBuffer();
    if (index === -1) return context.decodeAudioData(data);
    const pcm = new Int16Array(data);
    const buffer = context.createBuffer(1, pcm.length, 22050),
      channel = buffer.getChannelData(0);
    for (let i = 0; i < pcm.length; i++) channel[i] = pcm[i] / 32768;
    return buffer;
  })();
  bank.set(index, pending);
  try {
    return await pending;
  } catch (err) {
    bank.delete(index);
    throw err;
  }
}
async function preview(index, freq, strength = 1) {
  const ctx = audio(),
    id = ++previewId;
  voice?.stop();
  voice = null;
  const cue = index === -1;
  ignoreUntil = performance.now() + (cue ? 950 : 3100);
  let node;
  try {
    const buffer = await sample(index);
    if (id !== previewId) return;
    node = ctx.createBufferSource();
    node.buffer = buffer;
    if (!cue) node.playbackRate.value = freq / refs[index].frequency;
  } catch {
    if (id !== previewId || cue) return;
    node = ctx.createOscillator();
    node.frequency.value = freq;
    strength *= 0.3;
  }
  const gain = ctx.createGain(),
    start = ctx.currentTime;
  voice = node;
  gain.gain.setValueAtTime(cue ? 0.5 : 0.24 + 0.76 * strength ** 0.7, start);
  if (!cue) {
    gain.gain.setValueAtTime(gain.gain.value, start + 1.7);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + 3);
    vibrate[index] = {
      start: performance.now(),
      strength: 0.4 + 0.6 * strength,
    };
    paint();
  }
  ignoreUntil = performance.now() + (cue ? 950 : 3100);
  node.onended = () => {
    if (id === previewId && referencePlaying) {
      referencePlaying = false;
      actions();
    }
  };
  node.connect(gain).connect(ctx.destination);
  node.start();
  node.stop(start + (cue ? 0.9 : 3.1));
}
function pluck(i, strength = stringAttackStrength(0.65, 1)) {
  update({ auto: false, index: i });
  preview(i, hz(strings()[i]), strength);
}
function openSheet(title) {
  options.replaceChildren();
  $("#sheet-title").textContent = title;
  if (!sheet.open) sheet.showModal();
}
$("#dismiss").onclick = () => sheet.close();
sheet.onclick = (e) => {
  const r = sheet.getBoundingClientRect();
  if (
    e.target === sheet &&
    (e.clientX < r.left ||
      e.clientX > r.right ||
      e.clientY < r.top ||
      e.clientY > r.bottom)
  )
    sheet.close();
};
function tuningSheet(custom = pref.tuning === "custom") {
  openSheet(t.GuitarTuning);
  const cue = button(
    options,
    pref.sound ? t.TuningSoundOn : t.TuningSoundOff,
    () => {
      update({ sound: !pref.sound });
      cue.textContent = pref.sound ? t.TuningSoundOn : t.TuningSoundOff;
      cue.setAttribute("aria-pressed", pref.sound);
    },
    pref.sound,
  );
  button(options, t.CustomTuning, () => tuningSheet(!custom), custom);
  if (custom) {
    const hint = document.createElement("small");
    hint.textContent = t.CustomTuningHint;
    options.append(hint);
    const draft = pref.custom.slice();
    draft.forEach((m, i) => {
      const label = document.createElement("label");
      label.textContent = t.StringNumber.replace("{{number}}", 6 - i);
      const select = document.createElement("select");
      for (let n = 28; n <= 88; n++)
        select.add(new Option(noteLabel(n), n, false, n === m));
      select.onchange = () => (draft[i] = Number(select.value));
      label.append(select);
      options.append(label);
    });
    button(
      options,
      t.UseTuning,
      () => {
        update({ tuning: "custom", custom: draft });
        sheet.close();
      },
      true,
    );
  } else {
    const hint = document.createElement("small");
    hint.textContent = t.AlternateTuningHint;
    options.append(hint);
    const search = document.createElement("input");
    search.type = "search";
    search.placeholder = t.SearchTunings;
    search.setAttribute("aria-label", t.SearchTunings);
    options.append(search);
    const list = Object.entries(guitarTunings).map(([key, preset]) =>
      button(
        options,
        preset.label + "\n" + preset.notes.map(noteLabel).join(" · "),
        () => {
          update({ tuning: key });
          sheet.close();
        },
        key === pref.tuning,
      ),
    );
    search.oninput = () =>
      list.forEach(
        (el) =>
          (el.hidden = !el.textContent
            .toLowerCase()
            .includes(search.value.trim().toLowerCase())),
      );
  }
  sheet.scrollTop = 0;
}
function calibrate() {
  openSheet(t.TunerCalibration);
  const apply = (a4) => {
    update({ a4 });
    sheet.close();
  };
  for (const value of [432, 440, 442])
    button(
      options,
      "A4 · " + value + " Hz",
      () => apply(value),
      pref.a4 === value,
    );
  const label = document.createElement("label");
  label.textContent = t.ReferenceFrequency;
  const input = document.createElement("input");
  Object.assign(input, {
    type: "number",
    min: 400,
    max: 480,
    value: pref.a4,
    required: true,
  });
  label.append(input);
  options.append(label);
  button(
    options,
    t.ApplyCalibration,
    () => {
      if (input.reportValidity()) apply(+input.value);
    },
    true,
  );
}
function playReference() {
  if (referencePlaying) {
    haltVoice();
    return;
  }
  haltVoice();
  reset();
  referencePlaying = true;
  actions();
  const freq = hz(((octave ?? 4) + 1) * 12 + refNote, pref.a4);
  const closest = refs.reduce(
    (best, r, i) =>
      Math.abs(Math.log2(r.frequency / freq)) <
      Math.abs(Math.log2(refs[best].frequency / freq))
        ? i
        : best,
    0,
  );
  preview(closest, freq);
}
function actions() {
  $("#guitar").setAttribute("aria-pressed", !chromatic);
  $("#chromatic").setAttribute("aria-pressed", chromatic);
  const row = $(".tuner-actions");
  row.replaceChildren();
  const item = (label, value, handler, icon) => {
    const b = button(row, value, handler);
    const small = document.createElement("small");
    small.textContent = label;
    small.innerHTML =
      '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="' +
      icon +
      '"/></svg>' +
      label;
    b.prepend(small);
    return b;
  };
  if (chromatic) {
    item(
      t.TunerDisplay,
      pref.spectrum ? t.TunerSpectrum : t.TunerWave,
      () => update({ spectrum: !pref.spectrum }),
      "M1 12Q6 -3 12 12T23 12",
    );
    item(
      t.TunerCalibration,
      pref.a4 + " Hz",
      calibrate,
      "M3 7h18M3 16h18M9 4v6m6 3v6",
    );
    item(
      t.TunerReference,
      referencePlaying ? t.Pause : t.TabPlay,
      playReference,
      "M3 9h4l5-4v14l-5-4H3ZM16 8q4 4 0 8",
    ).setAttribute("aria-pressed", referencePlaying);
  } else {
    item(
      t.mode,
      pref.auto ? t.Auto : t.Manual,
      () => update({ auto: !pref.auto }),
      pref.auto
        ? "M2 10v4m5-9v14m5-17v20m5-16v12m5-8v4"
        : "M8 12V4a1.5 1.5 0 0 1 3 0v7-9h3v9-7h3v9-6h3v10q-1 6-9 5l-7-8q-1-4 4-1Z",
    );
    item(
      t.Tuning,
      pref.tuning === "custom"
        ? t.CustomTuning
        : guitarTunings[pref.tuning].label,
      () => tuningSheet(),
      "M6 2v20M12 2v20M18 2v20M3 8h6m0 7h6m0-9h6",
    ).setAttribute("aria-label", t.GuitarTuning);
  }
}
for (const mode of ["guitar", "chromatic"])
  $("#" + mode).onclick = () => {
    if (chromatic === (mode === "chromatic")) return;
    chromatic = !chromatic;
    drag = null;
    update({});
  };
function place(el, x, y, w, h) {
  Object.assign(el.style, {
    left: x + "px",
    top: y + "px",
    width: w + "px",
    height: h + "px",
  });
}
const frets = $("#frets"),
  references = $("#references");
const labels = standardTuning.map((_, i) => button(frets, "", () => pluck(i)));
function resize() {
  const width = stage.clientWidth,
    height = stage.clientHeight,
    dpr = Math.min(devicePixelRatio, 3);
  if (!width || !height) return;
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  c.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);
  frame = guitarLayout(width, height);
  const art = frame.artwork;
  place($(".wood"), art.left, art.top, art.width, art.height);
  stage.classList.toggle("alternate", chromatic);
  frets.hidden = chromatic;
  references.hidden = !chromatic;
  const controls = $(".switches").offsetHeight;
  boxTop = controls + 23;
  const span = guitarStringSpan(frame, boxTop),
    spacing = span.width / 5;
  labels.forEach((b, i) => {
    const midi = strings()[i],
      name = noteNames[midi % 12];
    b.innerHTML = name + "<small>" + (6 - i) + "</small>";
    b.setAttribute(
      "aria-label",
      t.TunerStringLabel.replace("{{number}}", 6 - i).replace(
        "{{note}}",
        noteLabel(midi),
      ),
    );
    const w = Math.min(50, spacing - 4);
    place(b, span.left + i * spacing - w / 2, boxTop, w, 50);
  });
  face = frame.hole;
  if (chromatic) {
    const top = controls + 16;
    const layout = chromaticLayout(width, Math.max(width, height - top - 8));
    face = { ...layout.hole, y: top + layout.hole.y };
    references.replaceChildren();
    const notes = document.createElement("div");
    references.append(notes);
    place(
      notes,
      layout.panelLeft,
      top + layout.panelTop,
      layout.panelWidth,
      layout.panelHeight,
    );
    noteNames.forEach((name, i) =>
      button(
        notes,
        name,
        () => {
          haltVoice();
          refNote = i;
          resize();
        },
        refNote === i,
      ),
    );
    const oct = button(
      references,
      t.OctaveButton.replace("{{value}}", octave ?? t.Auto),
      () => {
        openSheet(t.ChooseOctave);
        for (const n of [null, 1, 2, 3, 4, 5, 6])
          button(
            options,
            n ? t.OctaveButton.replace("{{value}}", n) : t.OctaveAutoReset,
            () => {
              octave = n;
              update({});
              sheet.close();
            },
            octave === n,
          );
      },
    );
    oct.insertAdjacentHTML("beforeend", icon("down"));
    place(
      oct,
      layout.octaveLeft,
      top + layout.octaveTop,
      layout.octaveWidth,
      44,
    );
  }
  paint();
}
function paint() {
  if (!drawId) drawId = requestAnimationFrame(draw);
}
function draw(now) {
  drawId = 0;
  if (!frame) return;
  const target = reading ? clamp(reading.cents / 50, -1, 1) : 0;
  rotation += (target - rotation) * 0.35;
  let moving = Math.abs(rotation - target) > 0.002;
  c.clearRect(0, 0, canvas.width, canvas.height);
  dial(c, face, reading, progress, rotation, chromatic ? levels : null);
  if (!chromatic) {
    c.save();
    c.beginPath();
    c.rect(0, 0, stage.clientWidth, boxTop);
    c.rect(0, boxTop + 50, stage.clientWidth, stage.clientHeight);
    c.clip();
    labels.forEach((b, i) => {
      const active = pref.auto ? reading?.index === i : pref.index === i;
      b.setAttribute("aria-pressed", !!active);
      b.style.setProperty(
        "--progress",
        (reading?.index === i ? progress * 100 : 0) + "%",
      );
      const plucked = vibrate[i],
        age = plucked ? now - plucked.start : Infinity;
      const strength = Math.max(
        age < (reduced.matches ? 450 : 3000)
          ? plucked.strength * 2 ** (-age / 300)
          : 0,
        active && reading ? Math.min(1, reading.volume / 0.15) : 0,
      );
      if (strength > 0.003 && !reduced.matches) moving = true;
      const bend =
        drag?.index === i
          ? drag.bend
          : reduced.matches
            ? 0
            : strength *
              (10 + instrument.strings[i].thickness) *
              Math.sin((now * Math.PI) / (112 - i * 8));
      metal(c, frame, i, bend);
    });
    c.restore();
  }
  if (moving) paint();
}
canvas.onpointerdown = (e) => {
  if (
    chromatic ||
    drag ||
    e.button !== 0 ||
    e.offsetY > frame.stringBottom + 10
  )
    return;
  const index = Math.round(
    ((e.offsetX - frame.stringLeft) * 5) / frame.stringWidth,
  );
  if (index < 0 || index > 5) return;
  audio();
  canvas.setPointerCapture(e.pointerId);
  drag = { index, x: e.clientX, id: e.pointerId, time: e.timeStamp, bend: 0 };
};
canvas.onpointermove = (e) => {
  if (drag?.id !== e.pointerId) return;
  const distance = e.clientX - drag.x;
  if (Math.abs(distance) > (frame.stringWidth / 5) * stringReleaseDistance(1)) {
    const start = drag;
    drag = null;
    pluck(
      start.index,
      stringSweepStrength(distance, e.timeStamp - start.time, 1),
    );
  } else {
    drag.bend = clamp(distance, -16, 16);
    paint();
  }
};
canvas.onpointerup = (e) => {
  if (drag?.id === e.pointerId) {
    const i = drag.index;
    drag = null;
    pluck(i);
  }
};
canvas.onlostpointercapture = canvas.onpointercancel = () => {
  drag = null;
  paint();
};

function measure(samples, rate) {
  const now = performance.now();
  if (now < ignoreUntil) {
    status.textContent = t.input[6];
    return;
  }
  let mean = 0;
  for (const x of samples) mean += x / samples.length;
  for (let i = 0; i < samples.length; i++) samples[i] -= mean;
  let energy = 0;
  for (const x of samples) energy += x * x;
  const volume = Math.sqrt(energy / samples.length);
  if (chromatic) levels = signalLevels(samples, rate, pref.spectrum);
  level.value = Math.min(1, Math.sqrt(volume * 12));
  const freq = pitch(samples, rate);
  if (!freq) {
    if (reading && now - previous < 250) return;
    if (reading) reset();
    else if (chromatic) paint();
    const msg = volume < 0.0001 && device.length > 1
      ? (t.input[7] ?? t.input[2])
      : t.input[volume < 0.0001 ? 2 : 3];
    if (status.textContent !== msg) status.textContent = msg;
    return;
  }
  const targets = strings();
  const delta = (m) => 1200 * Math.log2(freq / hz(m));
  const index = pref.auto
    ? targets.reduce(
        (best, m, i) =>
          Math.abs(delta(m)) < Math.abs(delta(targets[best])) ? i : best,
        0,
      )
    : pref.index;
  const midi = targets[index];
  const note = chromatic
    ? calibratedNote(freq, pref.a4)
    : {
        name: noteNames[midi % 12],
        octave: Math.floor(midi / 12) - 1,
        refFreq: hz(midi),
      };
  if (!note || (chromatic && octave !== null && octave !== note.octave)) {
    reset();
    return;
  }
  const cents = chromatic
    ? 1200 * Math.log2(freq / note.refFreq)
    : stringCents(freq, note.refFreq);
  if (cents === null) {
    if (reading && now - previous < 250) return;
    if (reading) reset();
    if (status.textContent !== t.input[3]) status.textContent = t.input[3];
    return;
  }
  if (note.refFreq !== reading?.refFreq) {
    since = outsideSince = 0;
    confirmed = false;
    progress = 0;
  }
  if (now - previous > 220) since = 0;
  previous = now;
  reading = { ...note, pitch: freq, cents, volume, index };
  const tuned = Math.abs(cents) <= 5;
  if (tuned) {
    outsideSince = 0;
    since ||= now;
    progress = confirmed ? 1 : Math.min(1, (now - since) / 1100);
    if (progress === 1 && !confirmed) {
      confirmed = true;
      if (!chromatic && pref.sound) preview(-1, 0);
    }
  } else {
    since = 0;
    if (Math.abs(cents) > 12) {
      outsideSince ||= now;
      if (now - outsideSince >= 450) confirmed = false;
    } else outsideSince = 0;
    if (!confirmed) progress = 0;
  }
  const message =
    note.name +
    note.octave +
    " · " +
    freq.toFixed(1) +
    " Hz · " +
    t.mic[tuned ? 5 : cents > 0 ? 4 : 3];
  if (status.textContent !== message) status.textContent = message;
  paint();
}
const inputs = $("#inputs"),
  level = $("#inputs meter"),
  device = $("#inputs select");
const inputKey = "freetune.tuner.input";
let sink, preferredInput = "";
try {
  preferredInput = localStorage.getItem(inputKey) || "";
} catch {}

// Only expose inputs the browser has already made available. Listing them
// never opens a microphone, including when restoring a previous choice.
async function listInputs(track, requested) {
  const id = request;
  try {
    const list = await navigator.mediaDevices.enumerateDevices();
    if (id !== request) return;
    const choices = list.filter(d => d.kind === "audioinput" && d.deviceId);
    const current = track?.getSettings?.().deviceId || requested || preferredInput;
    const selected = choices.some(d => d.deviceId === current)
      ? current : "default";
    device.replaceChildren(...choices.map(d => new Option(
      d.label || t.input[0], d.deviceId, false, d.deviceId === selected,
    )));
    device.hidden = choices.length < 2;
    inputs.hidden = !stream && device.hidden;
  } catch {
    // Audio can still work without an enumerated device list.
  }
}
listInputs();
level.hidden = true;
function release() {
  level.hidden = true;
  inputs.hidden = device.hidden;
  level.value = 0;
  sink?.disconnect();
  request++;
  clearInterval(timer);
  haltVoice();
  stream?.getTracks().forEach((track) => track.stop());
  stream = null;
  source?.disconnect();
  micLabel.textContent = t.mic[0];
  mic.setAttribute("aria-pressed", "false");
  reset();
}
device.onchange = () => {
  preferredInput = device.value;
  try {
    localStorage.setItem(inputKey, preferredInput);
  } catch {}
  if (mic.getAttribute("aria-pressed") !== "true") return;
  release();
  startMic(preferredInput);
};
mic.onclick = () => {
  if (stream && context.state !== "running") {
    audio();
    setTimeout(() => {
      if (stream && context.state !== "running") release();
    }, 750);
    return;
  }
  if (mic.getAttribute("aria-pressed") === "true") return release();
  return startMic(device.value || preferredInput);
};
async function startMic(deviceId) {
  haltVoice();
  const id = ++request;
  mic.setAttribute("aria-pressed", "true");
  micLabel.textContent = t.mic[1];
  status.textContent = t.input[1];
  try {
    const ctx = audio();
    const data = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: deviceId ? { exact: deviceId } : { ideal: "default" },
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
    });
    if (id !== request) {
      data.getTracks().forEach((track) => track.stop());
      return;
    }
    stream = data;
    audio();
    inputs.hidden = level.hidden = false;
    const track = stream.getAudioTracks()[0];
    listInputs(track, deviceId);
    track.onended = () => {
      if (request === id) {
        release();
        listInputs();
        status.textContent = t.input[5];
      }
    };
    source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = Math.min(
      32768,
      2 ** Math.ceil(Math.log2(ctx.sampleRate * 0.08)),
    );
    sink = ctx.createGain();
    sink.gain.value = 0;
    source.connect(analyser).connect(sink).connect(ctx.destination);
    const raw = new Float32Array(analyser.fftSize);
    const step = Math.max(1, Math.floor(ctx.sampleRate / 22050));
    const samples = new Float32Array(Math.floor(raw.length / step));
    timer = setInterval(() => {
      const label = ctx.state === "running" ? t.mic[1] : t.input[4];
      if (micLabel.textContent !== label) micLabel.textContent = label;
      if (ctx.state !== "running") {
        status.textContent = t.input[4];
        return;
      }
      analyser.getFloatTimeDomainData(raw);
      for (let i = 0; i < samples.length; i++) {
        let sum = 0;
        for (let j = 0; j < step; j++) sum += raw[i * step + j];
        samples[i] = sum / step;
      }
      measure(samples, ctx.sampleRate / step);
    }, 75);
  } catch (error) {
    if (id === request) {
      release();
      const unavailable = ["NotFoundError", "OverconstrainedError"].includes(error.name);
      if (unavailable) {
        preferredInput = "";
        try { localStorage.removeItem(inputKey); } catch {}
        listInputs();
      }
      status.textContent = unavailable ? (t.input[8] ?? t.input[5])
        : error.name === "NotReadableError" ? (t.input[9] ?? t.input[5])
        : t.mic[6];
    }
  }
}
function pause() {
  release();
  context?.suspend();
}
document.addEventListener("visibilitychange", () => {
  if (document.hidden && stream) pause();
});
addEventListener("pagehide", pause);
actions();
resize();
new ResizeObserver(resize).observe(stage);
document.fonts.load("16px TunerRoboto").then(paint);
