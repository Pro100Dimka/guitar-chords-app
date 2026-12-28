import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { inflateRawSync } from "node:zlib";

// Use the mobile PCM and FLAC decoders at build time without React Native.
const read = name => readFileSync("../src/components/" + name + ".ts", "utf8");
const codec = read("audio-asset-codec");
const source = [
  read("pcm-wave"),
  read("bundled-flac").replace(/^import .*;$/gm, ""),
  codec.match(/^function planeReader\([\s\S]*?^function\* unpack\([\s\S]*?^}/m)[0],
  "export { unpack };",
  'const toByteArray = s => Uint8Array.from(Buffer.from(s, "base64"));',
].join("\n");
const { unpack, decodeBundledFlac } = await import(
  "data:text/javascript;base64," + Buffer.from(stripTypeScriptTypes(source)).toString("base64")
);

export function decodeSample(block) {
  if (!block.includes(":")) return Buffer.from(block, "base64");
  let iter;
  if (block.startsWith("z:")) {
    // unpack saves a byte plane using slice(), which aliases on Node Buffers.
    iter = unpack(new Uint8Array(inflateRawSync(Buffer.from(block.slice(2), "base64"))));
  } else if (block.startsWith("f:") || block.startsWith("fw:")) {
    iter = decodeBundledFlac(block);
  } else throw Error("Unsupported sample encoding");
  let step;
  do {
    step = iter.next();
  } while (!step.done);
  return step.value;
}
