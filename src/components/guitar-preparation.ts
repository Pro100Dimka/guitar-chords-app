// A user's first pluck has to prepare one voice before it can sound. Let it
// borrow the JS slices otherwise spent decoding the remaining strings/strokes.
const playing = new Set<symbol>();
let changed: Promise<void> | undefined;
let wake: (() => void) | undefined;

function notify() {
  wake?.();
  wake = undefined;
  changed = undefined;
}

export function prioritizeGuitarTouch(signal: AbortSignal) {
  const token = Symbol();
  const release = () => {
    if (!playing.delete(token)) return;
    signal.removeEventListener("abort", release);
    notify();
  };
  if (!signal.aborted) {
    playing.add(token);
    signal.addEventListener("abort", release, { once: true });
    // A background task already waiting here may be this touch's own voice.
    notify();
  }
  return release;
}

export function waitForGuitarTouch() {
  if (!playing.size) return;
  return (changed ??= new Promise<void>((resolve) => {
    wake = resolve;
  }));
}
