import { playChordLayout } from "../src/screens/play/controls-layout";

test.each([100, 130, 160, 180, 220, 300])(
  "fingering fits between the arrows in %s points",
  (width) => {
    const layout = playChordLayout(width);
    expect(layout.arrowWidth * 2 + layout.diagramWidth + 2).toBeLessThanOrEqual(
      width
    );
    expect(layout.diagramWidth).toBeGreaterThan(0);
    expect(layout.diagramWidth).toBeLessThanOrEqual(114);
  }
);
