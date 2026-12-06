/** Let input and paint run between bounded pieces of non-transactional work. */
export function cooperativeWork(
  nextTurn = () =>
    new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    }),
  maxUnits = 16
) {
  let deadline = Date.now() + 4;
  let units = 0;
  return (): Promise<void> | undefined => {
    if (++units < maxUnits && Date.now() < deadline) return;
    return nextTurn().then(() => {
      deadline = Date.now() + 4;
      units = 0;
    });
  };
}

export type ParserWork<T> = Generator<void, T>;
export function finishParser<T>(work: ParserWork<T>): T {
  let step = work.next();
  while (!step.done) step = work.next();
  return step.value;
}

const parserAborted = () => {
  const error = new Error("Song parsing aborted");
  error.name = "AbortError";
  return error;
};
function parserTurn(signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const finish = () => {
      signal?.removeEventListener("abort", abort);
      resolve();
    };
    const abort = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      reject(parserAborted());
    };
    const timer = setTimeout(finish, 0);
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
  });
}

export async function finishParserAsync<T>(
  work: ParserWork<T>,
  signal?: AbortSignal,
  initialYield = true
): Promise<T> {
  try {
    if (initialYield) await parserTurn(signal);
    let deadline = Date.now() + 4,
      units = 0;
    while (true) {
      if (signal?.aborted) throw parserAborted();
      const step = work.next();
      if (step.done) return step.value;
      if (++units >= 1024 || Date.now() >= deadline) {
        await parserTurn(signal);
        deadline = Date.now() + 4;
        units = 0;
      }
    }
  } finally {
    // Cancellation discards the unfinished result and releases iterator state.
    work.return(undefined as T);
  }
}
