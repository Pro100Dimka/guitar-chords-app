import { toByteArray } from "base64-js";
import {
  prepareGuitar,
  tabNoteExpression
} from "../src/components/guitar-audio";
import { type TabNote } from "../src/components/tablature";

function firstAudibleFrame(note: TabNote) {
  const wave = prepareGuitar(
    [64],
    440,
    note.string,
    tabNoteExpression(note, 130)
  );
  const bytes = toByteArray(wave);
  const pcm = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const rate = pcm.getUint32(24, true);
  for (let i = 44; i < bytes.length; i += 2)
    if (Math.abs(pcm.getInt16(i, true)) > 100) return (i - 44) / (2 * rate);
  throw Error("Missing pluck");
}

test("measured arpeggio attacks already have their own ticks, while an entered roll keeps its delay", () => {
  const note: TabNote = { string: 5, tick: 6, duration: 6, fret: 0 };
  const plain = firstAudibleFrame(note);
  const manual = firstAudibleFrame({ ...note, pick: "arpeggio" });
  const plucked = firstAudibleFrame({
    ...note,
    pick: "arpeggio",
    attackKind: "arpeggio",
    attackSeconds: 0
  });
  expect(plucked).toBe(plain);
  expect(plucked).toBeLessThan(60 / 130 / 4);
  expect(manual - plain).toBeCloseTo(0.12, 4);
});
