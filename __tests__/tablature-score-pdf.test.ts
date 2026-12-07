import { scorePages, scorePdf } from "../src/components/tablature-score-pdf";
import { emptyTablature } from "../src/components/tablature";

test("PDF score engraves staff notation and paginates long scores", () => {
  const tab = {
    ...emptyTablature(80),
    barCount: 48,
    notes: Array.from({ length: 192 }, (_, index) => ({
      tick: index * 24,
      string: 5,
      fret: index % 12,
      duration: 24
    })),
    repeats: [{ startBar: 0, endBar: 1 }]
  };
  const pages = scorePages(tab, "Мелодія & бас");
  expect(pages.length).toBeGreaterThan(1);
  expect(pages[0].svg).toContain("<path");
  expect(pages[0].svg).toContain("Мелодія");
  expect(pages[0].svg).not.toMatch(/<text[^>]*>&#57\d+;/);
  expect(pages.every(({ width, height }) => width === 595 && height === 842)).toBe(true);
});

test("PDF preserves binary page payload and points xref at real objects", () => {
  const bytes = Uint8Array.from([0xff, 0xd8, 0, 0xff, 0xd9]);
  const pdf = scorePdf([{ bytes, width: 2, height: 3 }], "Ноти");
  const text = Array.from(pdf, (byte) => String.fromCharCode(byte)).join("");
  expect(text).toContain("%PDF-1.4");
  expect(text).toContain("/Filter /DCTDecode /Length 5");
  expect(text).toContain("/Title <FEFF041d043e04420438>");
  const xref = Number(/startxref\n(\d+)/.exec(text)?.[1]);
  expect(text.slice(xref)).toMatch(/^xref\n0 7/);
  const offsets = [...text.slice(xref).matchAll(/(\d{10}) 00000 n/g)];
  expect(offsets).toHaveLength(6);
  for (const [index, match] of offsets.entries())
    expect(text.slice(Number(match[1]))).toMatch(new RegExp(`^${index + 1} 0 obj`));
});
