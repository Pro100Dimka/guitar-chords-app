const scheduler: {
  unstable_LowPriority: number;
  unstable_UserBlockingPriority: number;
  unstable_scheduleCallback(priority: number, work: () => void): unknown;
  unstable_cancelCallback(task: unknown): void;
} = require("scheduler");

// Queue the next slice behind input and rendering without waiting for a
// timer tick when the runtime is free. Cancellation also releases the waiter.
function scheduledTurn(priority: number, signal?: AbortSignal) {
  return new Promise<void>((resolve) => {
    if (signal?.aborted) return resolve();
    const cancel = () => {
      scheduler.unstable_cancelCallback(task);
      resolve();
    };
    const task = scheduler.unstable_scheduleCallback(priority, () => {
      signal?.removeEventListener("abort", cancel);
      resolve();
    });
    signal?.addEventListener("abort", cancel, { once: true });
  });
}

export function backgroundTurn(signal?: AbortSignal) {
  return scheduledTurn(scheduler.unstable_LowPriority, signal);
}

export function inputTurn() {
  return scheduledTurn(scheduler.unstable_UserBlockingPriority);
}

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
  initialYield = true,
  nextTurn = parserTurn,
  sliceMs = 4
): Promise<T> {
  try {
    if (initialYield) await nextTurn(signal);
    let deadline = Date.now() + sliceMs,
      units = 0;
    while (true) {
      if (signal?.aborted) throw parserAborted();
      const step = work.next();
      if (step.done) return step.value;
      if (++units >= 1024 || Date.now() >= deadline) {
        await nextTurn(signal);
        deadline = Date.now() + sliceMs;
        units = 0;
      }
    }
  } finally {
    // Cancellation discards the unfinished result and releases iterator state.
    work.return(undefined as T);
  }
}
