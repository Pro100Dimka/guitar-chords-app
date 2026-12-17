import { fromByteArray, toByteArray } from "base64-js";
import { deflateSync, inflateSync, strFromU8, strToU8 } from "fflate";
import { normalizeTablature, type Tablature } from "./tablature";

// GP6 needs split voices and ties. Keep the editor events separately in a
// comment that readers can ignore. Any score edit invalidates this copy.
const marker = "<!--FreeTune-tab-v1:";
const maxSize = 16 * 1024 * 1024;

function checksum(score: string, payload: string) {
  let hash = 2166136261;
  for (const text of [score, payload]) {
    for (let i = 0; i < text.length; i++)
      hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  }
  return (hash >>> 0).toString(16);
}

export function withTabSnapshot(score: string, tab: Tablature) {
  const normalized = normalizeTablature(tab);
  if (!normalized) return score;
  const bytes = strToU8(JSON.stringify(normalized));
  if (!bytes.length || bytes.length > maxSize) return score;
  const payload = fromByteArray(deflateSync(bytes, { level: 1 }));
  return `${score}${marker}${checksum(score, payload)}:${bytes.length}:${payload}-->\n`;
}

export function readTabSnapshot(xml: string) {
  const start = xml.lastIndexOf(marker);
  if (start < 0) return;
  const match = /^([a-f0-9]+):(\d+):([A-Za-z0-9+/]+=*)-->\s*$/.exec(
    xml.slice(start + marker.length)
  );
  if (!match) return;
  const [, hash, length, payload] = match;
  const size = Number(length);
  if (
    !size ||
    size > maxSize ||
    hash !== checksum(xml.slice(0, start), payload)
  )
    return;
  try {
    // Bound decompression even for untrusted files. Detect truncation too.
    const bytes = inflateSync(toByteArray(payload), {
      out: new Uint8Array(size + 1)
    });
    if (bytes.length === size)
      return normalizeTablature(JSON.parse(strFromU8(bytes)));
  } catch {
    // The portable MusicXML score is still usable.
  }
}
