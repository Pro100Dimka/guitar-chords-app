import { pitch } from "./pitch.js";
const $ = (s) => document.querySelector(s);
const page = document.body.dataset.page;
const notes = ["E2", "A2", "D3", "G3", "B3", "E4"];
const hz = [82.407, 110, 146.832, 196, 246.942, 329.628];
let ctx;
function audio() {
  ctx ??= new AudioContext();
  if (ctx.state !== "running") ctx.resume();
  return ctx;
}
function sound(freq, time = audio().currentTime, length = 1.1) {
  const osc = ctx.createOscillator(),
    gain = ctx.createGain();
  osc.frequency.value = freq;
  osc.type = length < 0.1 ? "sine" : "triangle";
  gain.gain.setValueAtTime(0, time);
  gain.gain.linearRampToValueAtTime(0.18, time + 0.006);
  gain.gain.exponentialRampToValueAtTime(0.0001, time + length);
  osc.connect(gain).connect(ctx.destination);
  osc.start(time);
  osc.stop(time + length);
  return osc;
}
function button(parent, name, click) {
  const el = document.createElement("button");
  el.textContent = name;
  el.onclick = click;
  $(parent).append(el);
  return el;
}
const play = $("#play");
let timer,
  playing = false,
  sources = [],
  frame;
function stop() {
  clearInterval(timer);
  cancelAnimationFrame(frame);
  for (const osc of sources) osc.stop();
  sources = [];
  playing = false;
  if (play) play.textContent = "▶ " + play.dataset.play;
  document
    .querySelectorAll(".active")
    .forEach((e) => e.classList.remove("active"));
}
function transport(run) {
  play.onclick = () => {
    if (playing) return stop();
    audio();
    playing = true;
    play.textContent = "■ " + play.dataset.stop;
    run();
  };
}
if ($("#grid")) {
  const strings = [1, 2, 3, 4, 5, 4, 3, 2],
    frets = [0, 2, 2, 1, 0, 1, 2, 2];
  const cells = [];
  for (let i = 5; i >= 0; i--) {
    const row = document.createElement("div");
    row.textContent = notes[i][0];
    $("#grid").append(row);
    strings.forEach((s, k) => {
      const cell = document.createElement("span");
      if (s === i) {
        const el = document.createElement(page ? "select" : "b");
        el.setAttribute("aria-label", notes[i] + " · " + (k + 1));
        if (page) {
          for (let f = 0; f <= 12; f++) el.add(new Option(f, f));
          el.value = frets[k];
          el.onchange = () => {
            stop();
            frets[k] = +el.value;
            sound(hz[i] * 2 ** (frets[k] / 12));
          };
        } else el.textContent = frets[k];
        cell.append(el);
        cells[k] = cell;
      }
      row.append(cell);
    });
  }
  transport(() => {
    const start = ctx.currentTime + 0.04;
    sources = strings.map((s, k) =>
      sound(hz[s] * 2 ** (frets[k] / 12), start + k * 0.375, 0.78),
    );
    function animate() {
      const k = Math.floor((ctx.currentTime - start) / 0.375);
      if (k >= strings.length) return stop();
      cells.forEach((el, j) => el.classList.toggle("active", k === j));
      frame = requestAnimationFrame(animate);
    }
    animate();
  });
}
if (page === "metronome") {
  const range = $("input"),
    beats = $("#beats");
  let taps = [],
    count = 0,
    next = 0,
    queue = [];
  function tempo(v) {
    range.value = v;
    $("output").textContent = range.value;
  }
  range.oninput = () => tempo(range.value);
  for (const [id, d] of [
    ["#minus", -1],
    ["#plus", 1],
  ])
    $(id).onclick = () => tempo(+range.value + d);
  $("#tap").onclick = () => {
    const now = performance.now();
    if (now - taps.at(-1) > 2100) taps = [];
    taps.push(now);
    taps = taps.slice(-7);
    if (taps.length > 1)
      tempo(Math.round((60000 * (taps.length - 1)) / (now - taps[0])));
  };
  beats.onchange = () => {
    $("#lights").innerHTML = "<i></i>".repeat(+beats.value);
    count = 0;
    queue = [];
  };
  beats.onchange();
  transport(() => {
    next = ctx.currentTime + 0.03;
    count = 0;
    queue = [];
    function schedule() {
      const now = ctx.currentTime;
      if (next < now) next = now;
      if (next < now + 0.1) {
        sources = [sound(count ? 780 : 1280, next, 0.055)];
        queue.push([next, count]);
        next += 60 / +range.value;
        count = (count + 1) % +beats.value;
      }
      while (queue.length && queue[0][0] <= now) {
        const [, beat] = queue.shift();
        Array.from($("#lights").children).forEach((el, i) =>
          el.classList.toggle("active", beat === i),
        );
      }
    }
    schedule();
    timer = setInterval(schedule, 20);
  });
}
if (page === "chords") {
  const chords = {
    Am: "x02210",
    C: "x32010",
    D: "xx0232",
    Dm: "xx0231",
    E: "022100",
    Em: "022000",
    F: "133211",
    G: "320003",
    A: "x02220",
    B7: "x21202",
    A7: "x02020",
    D7: "xx0212",
  };
  const labels = JSON.parse($("[data-labels]").dataset.labels);
  for (const [name, shape] of Object.entries(chords)) {
    const choice = button("#choices", name, () => {
      $("#choices [aria-pressed=true]")?.setAttribute("aria-pressed", false);
      choice.setAttribute("aria-pressed", true);
      $("#diagram").replaceChildren();
      const frequencies = [];
      Array.from(shape).forEach((f, i) => {
        const freq = hz[i] * 2 ** (+f / 12);
        const el = button("#diagram", "", () => sound(freq));
        el.disabled = f === "x";
        if (!el.disabled) frequencies.push(freq);
        el.setAttribute(
          "aria-label",
          labels[1] +
            " " +
            (6 - i) +
            " " +
            (el.disabled ? labels[3] : +f ? labels[0] + " " + f : labels[2]),
        );
        el.innerHTML =
          "<span>" +
          (el.disabled ? "×" : +f ? "" : "O") +
          "</span><i>" +
          (+f ? '<b style="top:' + (+f - 0.5) * 25 + '%">' + f + "</b>" : "") +
          "</i>" +
          notes[i][0];
      });
      $("#strum").onclick = () => {
        const now = audio().currentTime;
        frequencies.forEach((freq, k) => sound(freq, now + k * 0.065, 1.6));
      };
    });
  }
  $("#choices button").click();
}
let release = () => {};
if (page === "tuner") {
  const labels = JSON.parse($("[data-mic]").dataset.mic);
  const mic = $("#mic"),
    status = $("[role=status]"),
    needle = $("#meter b");
  const buttons = notes.map((name, i) =>
    button("#strings", name, () => sound(hz[i], audio().currentTime, 2.4)),
  );
  let stream,
    source,
    version = 0;
  function reset() {
    $("output").textContent = "♪";
    status.textContent = labels[2];
    needle.style.left = "50%";
    buttons.forEach((b) => b.classList.remove("active"));
  }
  release = () => {
    version++;
    stop();
    stream?.getTracks().forEach((t) => t.stop());
    source?.disconnect();
    stream = null;
    mic.textContent = labels[0];
    reset();
  };
  mic.onclick = async () => {
    if (stream || mic.textContent === labels[1]) return release();
    const id = ++version;
    mic.textContent = labels[1];
    try {
      audio();
      const data = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
      if (id !== version) {
        data.getTracks().forEach((t) => t.stop());
        return;
      }
      stream = data;
      stream.getAudioTracks()[0].onended = release;
      source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = ctx.sampleRate > 96000 ? 8192 : 4096;
      source.connect(analyser);
      const buffer = new Float32Array(analyser.fftSize);
      timer = setInterval(() => {
        analyser.getFloatTimeDomainData(buffer);
        const freq = pitch(buffer, ctx.sampleRate);
        if (!freq) return reset();
        const offsets = hz.map((f) => 1200 * Math.log2(freq / f));
        const cents = offsets.reduce((a, b) =>
          Math.abs(a) < Math.abs(b) ? a : b,
        );
        const key = offsets.indexOf(cents);
        buttons.forEach((b, k) => b.classList.toggle("active", k === key));
        $("output").textContent = notes[key] + " · " + freq.toFixed(1) + " Hz";
        status.textContent =
          labels[Math.abs(cents) <= 5 ? 5 : cents > 0 ? 4 : 3];
        needle.style.left = Math.max(0, Math.min(100, 50 + cents)) + "%";
      }, 100);
    } catch {
      if (id === version) {
        release();
        status.textContent = labels[6];
      }
    }
  };
}
function closeAudio() {
  stop();
  release();
  ctx?.suspend();
}
addEventListener("pagehide", closeAudio);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) closeAudio();
});
document.addEventListener("click", (e) => {
  if (!e.target.closest(".language")) $(".language").open = false;
  const a = e.target.closest("[data-store]");
  if (a)
    (window.dataLayer ??= []).push({
      event: "store_click",
      store: a.dataset.store,
      language: document.documentElement.lang,
      page: page || "home",
    });
});
