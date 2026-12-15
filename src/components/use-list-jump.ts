import { useCallback, useEffect, useRef } from "react";

type Jump = { index: number; animated: boolean; viewPosition: number };
type List = {
  scrollToIndex: (jump: Jump) => void;
  scrollToOffset: (position: { offset: number; animated: boolean }) => void;
};

export function useListJump(
  getList: () => List | null,
  getCount: () => number
) {
  const pending = useRef<{ jump: Jump; list: List; retries: number } | null>(
    null
  );
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const cancel = useCallback(() => {
    pending.current = null;
    clearTimeout(timer.current);
    timer.current = undefined;
  }, []);
  useEffect(() => cancel, [cancel]);

  const scroll = useCallback(
    (jump: Jump) => {
      cancel();
      const list = getList();
      if (!list || jump.index < 0 || jump.index >= getCount()) return;
      pending.current = { jump, list, retries: 0 };
      list.scrollToIndex(jump);
    },
    [cancel, getCount, getList]
  );

  const onScrollToIndexFailed = useCallback(
    ({
      index,
      averageItemLength
    }: {
      index: number;
      averageItemLength: number;
    }) => {
      const request = pending.current;
      if (
        !request ||
        request.jump.index !== index ||
        request.list !== getList() ||
        index >= getCount() ||
        request.retries >= 3
      )
        return;
      if (Number.isFinite(averageItemLength) && averageItemLength > 0) {
        request.list.scrollToOffset({
          offset: index * averageItemLength,
          animated: false
        });
      }
      clearTimeout(timer.current);
      // Let the virtualized list lay out cells near the estimate before aligning the row.
      timer.current = setTimeout(
        () => {
          if (pending.current !== request || getList() !== request.list) return;
          if (index >= getCount()) {
            cancel();
            return;
          }
          request.retries++;
          request.list.scrollToIndex(request.jump);
        },
        80 * (request.retries + 1)
      );
    },
    [cancel, getCount, getList]
  );

  return { scroll, cancel, onScrollToIndexFailed };
}
