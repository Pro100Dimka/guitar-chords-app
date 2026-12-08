import React from "react";
import Renderer, { act } from "react-test-renderer";
import { useListJump } from "../src/components/use-list-jump";

test("a pending jump does not retry an index removed from the same list", async () => {
  jest.useFakeTimers();
  const list = { scrollToIndex: jest.fn(), scrollToOffset: jest.fn() };
  let jump!: ReturnType<typeof useListJump>;
  let count = 100;
  function Harness() {
    jump = useListJump(
      () => list,
      () => count
    );
    return null;
  }
  let screen!: Renderer.ReactTestRenderer;
  try {
    await act(async () => {
      screen = Renderer.create(<Harness />);
    });
    jump.scroll({ index: 80, animated: false, viewPosition: 0 });
    jump.onScrollToIndexFailed({ index: 80, averageItemLength: 40 });
    expect(list.scrollToOffset).toHaveBeenCalledTimes(1);
    count = 20;
    await act(async () => jest.advanceTimersByTimeAsync(100));
    expect(list.scrollToIndex).toHaveBeenCalledTimes(1);
    jump.scroll({ index: 80, animated: false, viewPosition: 0 });
    expect(list.scrollToIndex).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => screen?.unmount());
    jest.useRealTimers();
  }
});
