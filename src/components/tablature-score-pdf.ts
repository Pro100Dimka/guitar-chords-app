import { tablatureMusicXml } from "./tablature-score";
import type { Tablature } from "./tablature";
import glyphTable from "../../assets/score-font-paths.json";

// Bravura outlines used by alphaTab, in 1,000 units per em.
// See assets/notation-symbols.LICENSE.txt.
const glyphs: Record<string, readonly [number, string]> =
  glyphTable as unknown as Record<string, readonly [number, string]>;

const PAGE_WIDTH = 595;
const PAGE_HEIGHT = 842;
const MARGIN = 34;
const WIDTH = PAGE_WIDTH - 2 * MARGIN;
const HEIGHT = PAGE_HEIGHT - 2 * MARGIN;

export type ScorePage = { svg: string; width: number; height: number };
type ScoreSystem = { svg: string; height: number; top: number };
type JpegPage = { bytes: Uint8Array; width: number; height: number };

export function scorePages(tab: Tablature, title: string): ScorePage[] {
  const encoding = require("@sinonjs/text-encoding") as Pick<
    typeof globalThis,
    "TextEncoder" | "TextDecoder"
  >;
  for (const name of ["TextDecoder", "TextEncoder"] as const)
    if (typeof globalThis[name] !== "function")
      Object.assign(globalThis, { [name]: encoding[name] });
  const alpha: typeof import("@coderline/alphatab") = require("@coderline/alphatab");
  const settings = new alpha.Settings();
  settings.core.engine = "svg";
  settings.core.enableLazyLoading = false;
  settings.display.staveProfile = alpha.StaveProfile.Score;
  settings.display.padding = [4, 12, 4, 8];
  settings.notation.elements.set(alpha.NotationElement.TrackNames, false);
  const score = alpha.importer.ScoreLoader.loadScoreFromBytes(
    new TextEncoder().encode(tablatureMusicXml(tab, title)),
    settings
  );
  const renderer = new alpha.rendering.ScoreRenderer(settings);
  renderer.width = WIDTH;
  let failure: unknown;
  const systems: ScoreSystem[] = [];
  renderer.error.on((error) => {
    failure = error;
  });
  renderer.partialRenderFinished.on((part) => {
    if (typeof part.renderResult === "string" && part.height > 0)
      systems.push({
        svg: part.renderResult,
        height: part.height,
        top: part.y
      });
  });
  try {
    renderer.renderScore(score, [0]);
    if (failure || !systems.length)
      throw failure ?? new Error("ScoreRenderError");
  } finally {
    renderer.destroy();
  }

  const fontSize = settings.display.resources.engravingSettings.musicFontSize;
  const pages: ScorePage[] = [];
  let body = "";
  let y = 0;
  let prevEnd = 0;
  const finish = () => {
    pages.push({
      width: PAGE_WIDTH,
      height: PAGE_HEIGHT,
      svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${PAGE_WIDTH}" height="${PAGE_HEIGHT}" viewBox="0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}"><rect width="${PAGE_WIDTH}" height="${PAGE_HEIGHT}" fill="white"/><g transform="translate(${MARGIN} ${MARGIN})">${body}</g></svg>`
    });
    body = "";
    y = 0;
  };
  for (const system of systems) {
    const scale = Math.min(1, HEIGHT / system.height);
    const height = system.height * scale;
    const gap = Math.max(0, system.top - prevEnd);
    if (y > 0 && y + gap + height > HEIGHT) finish();
    if (y > 0) y += gap;
    const notation = system.svg
      .replace(/^<svg[^>]*>|<\/svg>$/g, "")
      // Skia's SVG renderer needs paths for alphaTab's CSS music font.
      .replace(
        /(<g\b[^>]*\bclass="at"[^>]*>)<text([^>]*)>((?:&#\d+;)+)<\/text>/g,
        (_, group: string, attrs: string, text: string) => {
          const size = Number(/font-size:\s*([\d.]+)%/.exec(attrs)?.[1] ?? 100);
          const scale = (fontSize * size) / 100000;
          const shapes = [...text.matchAll(/&#(\d+);/g)].map((match) => {
            const glyph = glyphs[match[1]];
            if (!glyph) throw new Error(`Missing score glyph ${match[1]}`);
            return glyph;
          });
          const center = attrs.includes('text-anchor="middle"');
          const fill = /fill="([^"]+)"/.exec(attrs)?.[1] ?? "#000000";
          let offset = center
            ? -shapes.reduce((sum, glyph) => sum + glyph[0], 0) / 2
            : 0;
          const paths = shapes
            .map(([advance, path]) => {
              const shape = `<path d="${path}" transform="translate(${offset} 0)"/>`;
              offset += advance;
              return shape;
            })
            .join("");
          return `${group}<g transform="scale(${scale} ${-scale})" fill="${fill}">${paths}</g>`;
        }
      );
    body += `<g transform="translate(0 ${y}) scale(${scale})">${notation}</g>`;
    y += height;
    prevEnd = system.top + system.height;
  }
  if (body) finish();
  return pages;
}

/** Package score page images as a standard A4 PDF without a print dialog. */
export function scorePdf(
  images: readonly JpegPage[],
  title: string
): Uint8Array {
  if (!images.length) throw new Error("ScoreRenderError");
  const chunks: Uint8Array[] = [];
  const offsets = [0];
  let length = 0;
  const append = (data: string | Uint8Array) => {
    const bytes =
      typeof data === "string"
        ? Uint8Array.from(data, (character) => character.charCodeAt(0))
        : data;
    chunks.push(bytes);
    length += bytes.length;
  };
  const object = (...parts: (string | Uint8Array)[]) => {
    const id = offsets.length;
    offsets.push(length);
    append(`${id} 0 obj\n`);
    parts.forEach(append);
    append("\nendobj\n");
  };
  append("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");
  object("<< /Type /Catalog /Pages 2 0 R >>");
  const kids = images.map((_, i) => `${4 + i * 3} 0 R`).join(" ");
  object(`<< /Type /Pages /Count ${images.length} /Kids [${kids}] >>`);
  const utf16 = title
    .split("")
    .map((value) => value.charCodeAt(0).toString(16).padStart(4, "0"))
    .join("");
  object(`<< /Title <FEFF${utf16}> >>`);
  for (const { bytes, width, height } of images) {
    const id = offsets.length;
    object(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] /Resources << /XObject << /Score ${id + 2} 0 R >> >> /Contents ${id + 1} 0 R >>`
    );
    const draw = `q\n${PAGE_WIDTH} 0 0 ${PAGE_HEIGHT} 0 0 cm\n/Score Do\nQ\n`;
    object(`<< /Length ${draw.length} >>\nstream\n${draw}endstream`);
    object(
      `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${bytes.length} >>\nstream\n`,
      bytes,
      "\nendstream"
    );
  }
  const xref = length;
  append(`xref\n0 ${offsets.length}\n0000000000 65535 f \n`);
  for (const offset of offsets.slice(1))
    append(`${String(offset).padStart(10, "0")} 00000 n \n`);
  append(
    `trailer\n<< /Size ${offsets.length} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  );
  const result = new Uint8Array(length);
  let index = 0;
  for (const chunk of chunks) {
    result.set(chunk, index);
    index += chunk.length;
  }
  return result;
}
