const recordedAudio: Record<
  string,
  () => typeof import("../../assets/guitar-recordings/Am.json")
> = {
  C: () => require("../../assets/guitar-recordings/C.json"),
  Cm: () => require("../../assets/guitar-recordings/Cm.json"),
  "C#": () => require("../../assets/guitar-recordings/Csharp.json"),
  "C#m": () => require("../../assets/guitar-recordings/Csharpm.json"),
  D: () => require("../../assets/guitar-recordings/D.json"),
  Dm: () => require("../../assets/guitar-recordings/Dm.json"),
  "D#": () => require("../../assets/guitar-recordings/Dsharp.json"),
  "D#m": () => require("../../assets/guitar-recordings/Dsharpm.json"),
  E: () => require("../../assets/guitar-recordings/E.json"),
  Em: () => require("../../assets/guitar-recordings/Em.json"),
  F: () => require("../../assets/guitar-recordings/F.json"),
  Fm: () => require("../../assets/guitar-recordings/Fm.json"),
  "F#": () => require("../../assets/guitar-recordings/Fsharp.json"),
  "F#m": () => require("../../assets/guitar-recordings/Fsharpm.json"),
  G: () => require("../../assets/guitar-recordings/G.json"),
  Gm: () => require("../../assets/guitar-recordings/Gm.json"),
  "G#": () => require("../../assets/guitar-recordings/Gsharp.json"),
  "G#m": () => require("../../assets/guitar-recordings/Gsharpm.json"),
  A: () => require("../../assets/guitar-recordings/A.json"),
  Am: () => require("../../assets/guitar-recordings/Am.json"),
  "A#": () => require("../../assets/guitar-recordings/Asharp.json"),
  "A#m": () => require("../../assets/guitar-recordings/Asharpm.json"),
  B: () => require("../../assets/guitar-recordings/B.json"),
  Bm: () => require("../../assets/guitar-recordings/Bm.json")
};

export function readRecording(chord: string) {
  return recordedAudio[chord]();
}
