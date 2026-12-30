import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";

// Each bar is two beats of eighth notes. String zero is the low E.
const bars = [
  ["Am", [[1, 0], [2, 2], [3, 2], [4, 1]]],
  ["C",  [[1, 3], [2, 2], [3, 0], [4, 1]]],
  ["G",  [[0, 3], [2, 0], [3, 0], [5, 3]]],
];
export const example = {
  tempo: 80, beatsPerBar: 2, barCount: bars.length,
  notes: bars.flatMap(([, notes]) => notes).map(([string, fret], i) =>
    ({ string, fret, tick: i * 12, duration: 12 })),
};

// Mix once at build time. The player only downloads the rendered clip on demand.
export function buildDemo() {
  const rate = 22050;
  const step = rate * 30 / example.tempo;
  const pcm = Array.from({ length: 6 }, (_, i) => {
    const data = readFileSync("dist/tuner-assets/" + i + ".pcm");
    return new Int16Array(data.buffer, data.byteOffset, data.length / 2);
  });
  const mix = new Float32Array(Math.round(example.notes.length * step));
  example.notes.forEach(({ string, fret }, i) => {
    const input = pcm[string], speed = 2 ** (fret / 12);
    const start = Math.round(i * step);
    const length = Math.min(mix.length - start, Math.round(2 * step));
    for (let j = 0; j < length; j++) {
      const pos = j * speed, k = Math.floor(pos);
      const sample = input[k] + (input[k + 1] - input[k]) * (pos - k);
      mix[start + j] += sample * Math.min(1, j / 32, (length - j) / (rate * .14));
    }
  });
  const peak = mix.reduce((max, x) => Math.max(max, Math.abs(x)), 0);
  if (!peak) throw Error("Invalid guitar demo");
  const wav = Buffer.alloc(44 + mix.length * 2);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(wav.length - 44, 40);
  mix.forEach((x, i) => wav.writeInt16LE(Math.round(x / peak * 28000), 44 + 2 * i));
  const version = createHash("sha256").update(wav).digest("hex").slice(0, 12);
  writeFileSync("dist/example.wav", wav);

  const energy = Array.from({ length: 120 }, (_, i) => {
    const bin = mix.subarray(i * mix.length / 120, (i + 1) * mix.length / 120);
    return bin.reduce((sum, x) => sum + x * x, 0) / bin.length;
  });
  const maxEnergy = Math.max(...energy);
  const waveform = energy.map((level, i) => {
    const h = 2 + Math.round(26 * level / maxEnergy);
    return `M${i * 4 + 2} ${30 - h}v${2 * h}`;
  }).join("");
  const score = bars.map(([name, notes]) =>
    `<div class="demo-bar"><b>${name}</b>${notes.map(([string, fret], i) =>
      `<span style="grid-column:${i + 1};grid-row:${7 - string}">${fret}</span>`).join("")}</div>`
  ).join("");
  return `<div class="demo-track" dir="ltr">
    <audio preload="none" src="/example.wav?v=${version}"></audio>
    <svg viewBox="0 0 480 60" preserveAspectRatio="none" aria-hidden="true"><path d="${waveform}"/></svg>
    <div class="demo-score"><div class="string-names">${[..."EBGDAE"].map(n => `<span>${n}</span>`).join("")}</div>${score}</div>
    <div class="playhead" aria-hidden="true"></div>
  </div>`;
}
