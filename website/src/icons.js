// Shared by the static renderer and interactive controls. All paths use a 24px grid.
const paths = {
  mic: "M9 5a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0zM5 10v1a7 7 0 0 0 14 0v-1m-7 8v4m-3 0h6",
  shield: "M12 2 4 5v6q0 7 8 11 8-4 8-11V5zM8.5 11.5l2.5 2.5 4.5-5",
  pick: "M12 3C6 3 2 5 3.5 10.5S9.5 21 12 21s7-5 8.5-10.5S18 3 12 3ZM8 8q2-1.5 5-1",
  wave: "M3 10v4m4-8v12m5-16v20m5-16v12m4-8v4",
  tuner: "M7 3v8a5 5 0 0 0 10 0V3m-5 13v6M5 3h4m6 0h4",
  metro: "M4 21 9 3h5l2 6m2 5 2 7H4m6-4L21 5m-5 2 3 3M8 17h8",
  chords: "M3 5h18M3 12h18M3 19h18M6 3v18M12 3v18M18 3v18M5 8h2v1H5zm12 7h2v1h-2z",
  tabs: "M3 6h10M3 11h9M3 16h5M17 16V6h5m-5 10a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
  globe: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M2 12h20M12 2q-8 10 0 20 8-10 0-20",
  download: "M12 3v12m-5-5 5 5 5-5M4 16v3q0 2 2 2h12q2 0 2-2v-3",
  arrow: "M5 19 19 5M6 5h13v13",
  close: "M6 6l12 12M6 18 18 6",
  plus: "M5 12h14M12 5v14",
  minus: "M5 12h14",
  marks: "M5 9h14M12 3v12M5 20h14",
  bars: "M3 5h18v14H3zM9 5v14M15 5v14",
  check: "M4 12l5 5L20 6",
  up: "M6 15l6-6 6 6",
  down: "M6 9l6 6 6-6",
  prev: "M15 6l-6 6 6 6",
  next: "M9 6l6 6-6 6",
  left: "M20 12H4m7-7-7 7 7 7",
  right: "M4 12h16m-7-7 7 7-7 7",
  higher: "M12 20V4m-7 7 7-7 7 7",
  lower: "M12 4v16m-7-7 7 7 7-7",
  undo: "M9 5 3 11l6 6m-6-6h11q7 0 7 8",
  redo: "M15 5l6 6-6 6m6-6H10q-7 0-7 8",
  expand: "M4 10V4h6m4 0h6v6m0 4v6h-6m-4 0H4v-6",
  shrink: "M10 4v6H4m16 0h-6V4m0 16v-6h6M4 14h6v6",
  loop: "M3 11V9a3 3 0 0 1 3-3h14l-3-3m0 6 3-3m1 7v2a3 3 0 0 1-3 3H4l3 3m0-6-3 3",
  erase: "M2 12l6-8h14v16H8zm10-3 6 6m-6 0 6-6",
  record: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M14 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0",
  note: "M10 17V6l11-3v12M10 17a3.5 3 0 1 1-7 0 3.5 3 0 1 1 7 0M21 15a3.5 3 0 1 1-7 0 3.5 3 0 1 1 7 0",
};
const filled = {
  play: "M6 4q0-2 2-1l13 8q1.5 1 0 2L8 21q-2 1-2-1Z",
  pause: "M5 4h5v16H5zM14 4h5v16h-5z",
  stop: "M5 5h14v14H5z",
  first: "M4 4h2v16H4zm4 8 12-8v16z",
  last: "M20 4h-2v16h2zm-4 8L4 4v16z",
  menu: "M14 5a2 2 0 1 1-4 0 2 2 0 1 1 4 0m0 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0m0 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0",
};
export function icon(name) {
  const solid = Object.hasOwn(filled, name);
  if (!solid && !Object.hasOwn(paths, name)) throw Error("Unknown icon " + name);
  const paint = solid ? 'fill="currentColor"' :
    'fill="none" stroke="currentColor" stroke-width="1.85" stroke-linejoin="round" stroke-linecap="round"';
  return `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path ${paint} d="${solid ? filled[name] : paths[name]}"/></svg>`;
}
export function setIcon(element, name, text) {
  element.innerHTML = icon(name);
  if (text != null) element.append(" " + text);
}
