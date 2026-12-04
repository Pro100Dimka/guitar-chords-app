/** Keep controls at the top, leaving the guitar body clear for strumming. */
export function playControlsLayout(height: number, dockHeight: number) {
  const dockTop = 8;
  const tabsTop = dockTop + dockHeight + 12;
  const available = height - tabsTop - 88;
  const zoomHeight = Math.max(152, Math.min(260, available));
  return {
    compact: zoomHeight < 196,
    dockTop,
    top: available < 152 ? -zoomHeight - 8 : 80,
    height: zoomHeight,
    tabsTop
  };
}

/** Keep the chord and fingering side by side even inside a narrow transport. */
export function playChordLayout(width: number) {
  const available = Math.max(0, width);
  const arrowWidth = available < 180 ? 20 : 24;
  const centerWidth = Math.max(0, available - arrowWidth * 2);
  const diagramWidth = Math.min(102, Math.max(0, centerWidth * 0.58));
  return {
    arrowWidth,
    diagramWidth,
    nameWidth: Math.max(0, centerWidth - diagramWidth - 6)
  };
}
