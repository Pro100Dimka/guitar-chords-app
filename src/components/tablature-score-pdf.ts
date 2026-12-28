import { musicXmlWork } from "./tablature-score";
import {
  backgroundTurn,
  finishParser,
  finishParserAsync
} from "./cooperative-work";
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
type ScoreSystem = {
  id: string;
  height: number;
  top: number;
  firstBar: number;
};
type JpegPage = { bytes: Uint8Array; width: number; height: number };

export function prepareScorePages(tab: Tablature, title: string) {
  return finishParser(scorePageWork(tab, title));
}

export function prepareScorePagesAsync(
  tab: Tablature,
  title: string,
  signal?: AbortSignal
) {
  return finishParserAsync(
    scorePageWork(tab, title),
    signal,
    true,
    backgroundTurn
  );
}

function* scorePageWork(tab: Tablature, title: string) {
  const xml = yield* musicXmlWork(tab, title, false, false);
  yield;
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
  settings.core.enableLazyLoading = true;
  settings.display.staveProfile = alpha.StaveProfile.Score;
  settings.display.padding = [4, 12, 4, 8];
  const bytes = new TextEncoder().encode(xml);
  yield;
  const score = alpha.importer.ScoreLoader.loadScoreFromBytes(bytes, settings);
  // Cancellation here skips layout before any renderer needs disposal.
  yield;
  settings.notation.elements.set(
    alpha.NotationElement.TrackNames,
    score.tracks.length > 1
  );
  const renderer = new alpha.rendering.ScoreRenderer(settings);
  const environment = alpha.Environment as {
    webPlatform: typeof alpha.Environment.webPlatform;
  };
  renderer.width = WIDTH;
  let failure: unknown;
  let rendered: string | undefined;
  const systems: ScoreSystem[] = [];
  renderer.error.on((error) => {
    failure = error;
  });
  renderer.partialLayoutFinished.on((part) => {
    if (part.height > 0)
      systems.push({
        id: part.id,
        height: part.height,
        top: part.y,
        firstBar: part.firstMasterBarIndex
      });
  });
  renderer.partialRenderFinished.on((part) => {
    if (typeof part.renderResult === "string") rendered = part.renderResult;
  });
  const renderHeadless = (render: () => void) => {
    const platform = environment.webPlatform;
    // Hermes has no DOM canvas. Use alphaTab's headless SVG font metrics.
    if (!("document" in globalThis))
      environment.webPlatform = alpha.WebPlatform.NodeJs;
    try {
      render();
      if (failure) throw failure;
    } finally {
      environment.webPlatform = platform;
    }
  };
  try {
    renderHeadless(() =>
      renderer.renderScore(
        score,
        score.tracks.map((_, index) => index)
      )
    );
    if (!systems.length) throw new Error("ScoreRenderError");
  } catch (error) {
    renderer.destroy();
    throw error;
  }

  const fontSize = settings.display.resources.engravingSettings.musicFontSize;
  const pages: (() => ScorePage)[] = [];
  let page: { id: string; y: number; scale: number }[] = [];
  let y = 0;
  let prevEnd = 0;
  const finish = () => {
    const systems = page;
    pages.push(() => ({
      width: PAGE_WIDTH,
      height: PAGE_HEIGHT,
      svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${PAGE_WIDTH}" height="${PAGE_HEIGHT}" viewBox="0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}"><rect width="${PAGE_WIDTH}" height="${PAGE_HEIGHT}" fill="white"/><g transform="translate(${MARGIN} ${MARGIN})">${systems.map(renderSystem).join("")}</g></svg>`
    }));
    page = [];
    y = 0;
  };
  const renderSystem = (system: (typeof page)[number]) => {
    rendered = undefined;
    renderHeadless(() => renderer.renderResult(system.id));
    const svg = rendered as string | undefined;
    rendered = undefined;
    if (svg === undefined) throw new Error("ScoreRenderError");
    const notation = svg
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
    return `<g transform="translate(0 ${system.y}) scale(${system.scale})">${notation}</g>`;
  };
  for (const system of systems) {
    const gap = Math.max(0, system.top - prevEnd);
    const remaining = HEIGHT - y - gap;
    // alphaTab emits the heading separately. Keep the first staff system
    // on its page even when a large ensemble needs the full page height.
    const available =
      system.firstBar === 0 && y > 0 && remaining > 0 ? remaining : HEIGHT;
    const height = Math.min(system.height, available);
    const scale = height / system.height;
    if (y > 0 && height > remaining) finish();
    if (y > 0) y += gap;
    page.push({ id: system.id, y, scale });
    y += height;
    prevEnd = system.top + system.height;
  }
  if (page.length) finish();
  return { pages, dispose: () => renderer.destroy() };
}

/** Package score page images as a standard A4 PDF without a print dialog. */
export async function writeScorePdf(
  pageCount: number,
  title: string,
  renderPage: (index: number) => JpegPage | Promise<JpegPage>,
  write: (bytes: Uint8Array) => Promise<void>
) {
  if (!pageCount) throw new Error("ScoreRenderError");
  const chunks: Uint8Array[] = [];
  const offsets = [0];
  let length = 0;
  let buffered = 0;
  const append = (data: string | Uint8Array) => {
    const bytes =
      typeof data === "string"
        ? Uint8Array.from(data, (character) => character.charCodeAt(0))
        : data;
    chunks.push(bytes);
    length += bytes.length;
    buffered += bytes.length;
  };
  const flush = async () => {
    const result = new Uint8Array(buffered);
    let index = 0;
    for (const chunk of chunks) {
      result.set(chunk, index);
      index += chunk.length;
    }
    chunks.length = 0;
    buffered = 0;
    await write(result);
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
  const kids = Array.from(
    { length: pageCount },
    (_, i) => `${4 + i * 3} 0 R`
  ).join(" ");
  object(`<< /Type /Pages /Count ${pageCount} /Kids [${kids}] >>`);
  const utf16 = title
    .split("")
    .map((value) => value.charCodeAt(0).toString(16).padStart(4, "0"))
    .join("");
  object(`<< /Title <FEFF${utf16}> >>`);
  await flush();
  for (let page = 0; page < pageCount; page++) {
    const { bytes, width, height } = await renderPage(page);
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
    await flush();
  }
  const xref = length;
  append(`xref\n0 ${offsets.length}\n0000000000 65535 f \n`);
  for (const offset of offsets.slice(1))
    append(`${String(offset).padStart(10, "0")} 00000 n \n`);
  append(
    `trailer\n<< /Size ${offsets.length} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  );
  await flush();
}
