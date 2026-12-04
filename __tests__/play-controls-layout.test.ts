import { playChordLayout } from "../src/screens/play/controls-layout";

test.each([100, 130, 160, 180, 220, 300])(
  "chord name and diagram fit side by side in %s points",
  (width) => {
    const layout = playChordLayout(width);
    expect(
      layout.arrowWidth * 2 + layout.nameWidth + layout.diagramWidth + 6
    ).toBeLessThanOrEqual(width);
    expect(layout.nameWidth).toBeGreaterThan(0);
    expect(layout.diagramWidth).toBeLessThanOrEqual(102);
  }
);
