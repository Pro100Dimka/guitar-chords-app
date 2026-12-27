import {
  tabPlaybackEnd,
  tabBeatTicks,
  tabBarTicks,
  tablatureLength,
  TAB_TICKS_PER_BEAT,
  TAB_TUNING,
} from "./tablature.js";
import { tablatureTrack, audibleParts } from "./tablature-tracks.js";
import { drumLane, TAB_DRUMS } from "./tablature-drums.js";
import bass from "./bass.js";
import rates from "../metro/rates.js";
import instrument from "../tuner-assets/instrument.js";
let ctx,
  timer,
  frame,
  revision = 0;
const cache = new Map(),
  voices = new Set();
function ready() {
  ctx ??= new AudioContext();
  if (ctx.state !== "running") ctx.resume();
}
function sample(url, rate = 22050, channels = 1) {
  if (!cache.has(url))
    cache.set(
      url,
      (async () => {
        const response = await fetch(url);
        if (!response.ok) throw Error(url);
        const data = await response.arrayBuffer();
        if (url.endsWith(".wav")) return ctx.decodeAudioData(data);
        const raw = new Int16Array(data),
          buffer = ctx.createBuffer(channels, raw.length / channels, rate);
        for (let ch = 0; ch < channels; ch++) {
          const output = buffer.getChannelData(ch);
          for (let i = 0; i < output.length; i++)
            output[i] = raw[i * channels + ch] / 32768;
        }
        return buffer;
      })().catch((err) => {
        cache.delete(url);
        throw err;
      }),
    );
  return cache.get(url);
}
function event(n, tab) {
  const i = n.string;
  let audio,
    rate = 1;
  if (tab.instrument === "drums") {
    const k = TAB_DRUMS[drumLane(i, n.fret)].sample;
    audio = sample("/metro/" + k + ".pcm", rates[k]);
  } else if (tab.instrument === "bass") {
    const ix = bass.reduce(
      (best, v, k) =>
        Math.abs(v - n.fret) < Math.abs(bass[best] - n.fret) ? k : best,
      0,
    );
    audio = sample("/score/bass-" + i + "-" + ix + ".pcm", 48000, 2);
    rate = 2 ** ((n.fret - bass[ix]) / 12);
  } else {
    audio = sample("/tuner-assets/" + i + ".pcm");
    rate =
      (440 * 2 ** (((tab.tuning ?? TAB_TUNING)[i] + n.fret - 69) / 12)) /
      instrument.refs[i].frequency;
  }
  return {
    audio,
    rate,
    tick: n.tick,
    gain: 0.45 * Math.sqrt((n.velocity ?? 64) / 64),
    n,
  };
}
function sound(e, time, length) {
  const v = ctx.createBufferSource(),
    amp = ctx.createGain();
  v.buffer = e.buffer;
  v.playbackRate.value = e.rate;
  v.connect(amp).connect(ctx.destination);
  const fx = e.n?.techniques || [];
  if (fx.includes("palmMute")) length = Math.min(length, 0.14);
  if (fx.includes("harmonic")) v.playbackRate.value *= 2;
  if (fx.includes("bend")) {
    v.detune.setValueAtTime(0, time);
    v.detune.linearRampToValueAtTime(200, time + length * 0.6);
  }
  if (fx.includes("vibrato"))
    for (let i = 0; i < Math.min(length, 5); i += 0.04)
      v.detune.setValueAtTime(22 * Math.sin(i * 32), time + i);
  amp.gain.setValueAtTime(e.gain, time);
  amp.gain.setTargetAtTime(0, time + Math.max(0.01, length - 0.025), 0.012);
  voices.add(v);
  v.onended = () => voices.delete(v);
  v.start(time);
  v.stop(time + length + 0.04);
}
export function stop() {
  revision++;
  clearInterval(timer);
  cancelAnimationFrame(frame);
  for (const v of voices) v.stop();
  voices.clear();
}
export async function preview(notes, tab) {
  stop();
  ready();
  const id = revision;
  await Promise.all(
    notes.map(async (n) => {
      const e = event(n, tab);
      e.buffer = await e.audio;
      if (id === revision) sound(e, ctx.currentTime, 0.85);
    }),
  );
}
export async function run(score, offset, loop, click, paint, done, end) {
  stop();
  ready();
  const id = revision,
    events = [],
    unit = 60 / score.tempo / TAB_TICKS_PER_BEAT;
  const length = end ?? tablatureLength(score);
  audibleParts(score).forEach((on, i) => {
    if (!on) return;
    const tab = tablatureTrack(score, i);
    for (const n of tab.notes)
      if (n.tick >= offset && n.tick < length)
        events.push({
          ...event(n, tab),
          length: (tabPlaybackEnd(tab, n) - n.tick) * unit,
        });
  });
  if (click)
    for (
      let tick = Math.ceil(offset / tabBeatTicks(score)) * tabBeatTicks(score);
      tick < length;
      tick += tabBeatTicks(score)
    )
      events.push({
        tick,
        rate: 1,
        audio: sample(
          "/metro/click" + (tick % tabBarTicks(score) ? 1 : 2) + ".wav",
        ),
        gain: 0.55,
        length: 0.06,
      });
  events.sort((a, b) => a.tick - b.tick);
  await Promise.all(events.map(async (e) => (e.buffer = await e.audio)));
  if (revision !== id) return;
  const start = ctx.currentTime + 0.045,
    cycle = (length - offset) * unit;
  let i = 0,
    pass = 0;
  function schedule() {
    while (events.length && (loop || pass === 0)) {
      const e = events[i],
        time = start + pass * cycle + (e.tick - offset) * unit;
      if (time > ctx.currentTime + 0.15) break;
      if (time >= ctx.currentTime - 0.02)
        sound(e, time, Math.min(e.length, (length - e.tick) * unit));
      if (++i === events.length) {
        i = 0;
        pass++;
      }
    }
  }
  function draw() {
    const elapsed = Math.max(0, ctx.currentTime - start);
    if (!loop && elapsed >= cycle) {
      done();
      return;
    }
    paint(offset + (elapsed % cycle) / unit);
    frame = requestAnimationFrame(draw);
  }
  schedule();
  timer = setInterval(schedule, 28);
  draw();
}
