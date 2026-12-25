import { freeMs } from './freeTime.js';
import {
  readRiseToWhole,
  showEveryLine,
  showWholeLines,
} from './wholeLines.js';

const middleShare = 0.5;
const restMs = 120;

type Unsubscribe = () => void;

export type TopLine = {
  getIndex: () => number | undefined;
  subscribe: (callback: () => void) => Unsubscribe;
};

export type FollowScrollControllerOptions = {
  element: HTMLElement;
  getActiveIndex: () => number;
  subscribeActiveIndex: (callback: () => void) => Unsubscribe;
  subscribeSeek: (callback: () => void) => Unsubscribe;
  topLine: TopLine;
  getLines: () => HTMLElement[];
  isMoving: () => boolean;
  isDragging: () => boolean;
};

export type FollowScrollController = {
  reset: () => void;
  showActive: () => void;
  dispose: () => void;
};

type HeldLine = {
  line: HTMLElement;
  share: number;
};

export const createFollowScrollController = (
  options: FollowScrollControllerOptions,
): FollowScrollController => {
  const {
    element,
    getActiveIndex,
    subscribeActiveIndex,
    subscribeSeek,
    topLine,
    getLines,
    isMoving,
    isDragging,
  } = options;
  const listening = new AbortController();
  const { signal } = listening;
  let userScroll = false;
  let touching = false;
  let free: ReturnType<typeof setTimeout> | undefined = undefined;
  let rest: ReturnType<typeof setTimeout> | undefined = undefined;
  let placed: { index: number; scrolled: boolean } | undefined = undefined;
  let held: HeldLine | undefined = undefined;
  let leftAt: number | undefined = undefined;
  let knownWidth = element.clientWidth;
  let knownHeight = element.clientHeight;

  const getShare = (line: HTMLElement): number => {
    const view = element.getBoundingClientRect();
    const { top, height } = line.getBoundingClientRect();
    return (top + height / 2 - view.top) / view.height;
  };

  const isCutAtTop = (line: HTMLElement): boolean =>
    line.getBoundingClientRect().top < element.getBoundingClientRect().top;

  const getDistance = (value: HeldLine): number =>
    Math.abs(value.share - middleShare);

  const findMiddleLine = (): HeldLine | undefined =>
    getLines()
      .map((line) => ({ line, share: getShare(line) }))
      .reduce<HeldLine | undefined>(
        (nearest, next) =>
          nearest && getDistance(nearest) <= getDistance(next) ? nearest : next,
        undefined,
      );

  const placeOnTop = (index: number, behavior: ScrollBehavior) => {
    const line = getLines().at(index);
    if (!line) return;
    placed = undefined;
    held = undefined;
    userScroll = false;
    const rise =
      line.getBoundingClientRect().top - element.getBoundingClientRect().top;
    element.scrollTo({ top: element.scrollTop + rise, behavior });
    showWholeLines(getLines(), element);
  };

  const place = (behavior: ScrollBehavior) => {
    const topIndex = topLine.getIndex();
    if (topIndex !== undefined) {
      placeOnTop(topIndex, behavior);
      return;
    }
    const index = getActiveIndex();
    if (behavior === 'instant' && placed?.index === index) {
      if (placed.scrolled) {
        userScroll = false;
      }
      return;
    }
    placed = undefined;
    const line = index < 0 ? undefined : getLines().at(index);
    if (!line) return;
    const share = getShare(line);
    const scrolled = isCutAtTop(line) || share > middleShare;
    held = { line, share: scrolled ? middleShare : share };
    if (scrolled) {
      userScroll = false;
      line.scrollIntoView({ block: 'center', behavior });
    }
    if (behavior === 'instant') {
      placed = { index, scrolled };
    }
  };

  const settle = () => {
    if (touching || topLine.getIndex() === undefined) {
      return;
    }
    const lines = getLines();
    const rise = readRiseToWhole(lines, element);
    if (rise === 0) {
      showWholeLines(lines, element);
    } else {
      element.scrollBy({ top: rise, behavior: 'smooth' });
    }
  };

  const followUnderTop = () => {
    clearTimeout(rest);
    if (!userScroll) {
      showWholeLines(getLines(), element);
      return;
    }
    showEveryLine(getLines());
    rest = setTimeout(settle, restMs);
  };

  const leaveTop = (firstLineTop: number) => {
    leftAt = undefined;
    const lines = getLines();
    showEveryLine(lines);
    element.scrollTop += lines[0].getBoundingClientRect().top - firstLineTop;
    if (!isDragging()) {
      place('smooth');
    }
  };

  const resizes = new ResizeObserver(() => {
    knownWidth = element.clientWidth;
    knownHeight = element.clientHeight;
    placed = undefined;
    if (leftAt !== undefined) {
      leaveTop(leftAt);
      return;
    }
    const topIndex = topLine.getIndex();
    if (topIndex !== undefined && !held) {
      placeOnTop(topIndex, 'instant');
      return;
    }
    if (held && !isDragging()) {
      userScroll = false;
      element.scrollTop +=
        (getShare(held.line) - held.share) * element.clientHeight;
    }
    if (topIndex !== undefined) {
      showWholeLines(getLines(), element);
    }
  });
  resizes.observe(element);
  for (const line of getLines()) {
    resizes.observe(line);
  }

  const unsubscribeActiveIndex = subscribeActiveIndex(() => {
    if (isMoving() && free === undefined) {
      place('smooth');
    }
  });
  const unsubscribeSeek = subscribeSeek(() => {
    place('instant');
  });
  const unsubscribeTopLine = topLine.subscribe(() => {
    clearTimeout(free);
    free = undefined;
    const topIndex = topLine.getIndex();
    if (topIndex === undefined) {
      leftAt = getLines().at(0)?.getBoundingClientRect().top;
    } else {
      leftAt = undefined;
      placeOnTop(topIndex, 'instant');
    }
  });
  for (const type of ['pointerdown', 'touchmove', 'wheel', 'keydown']) {
    element.addEventListener(
      type,
      (event) => {
        if (event.type !== 'pointerdown' || event.target === element) {
          userScroll = true;
        }
      },
      { passive: true, signal },
    );
  }
  for (const type of ['touchstart', 'touchend', 'touchcancel']) {
    element.addEventListener(
      type,
      () => {
        touching = type === 'touchstart';
        clearTimeout(rest);
        rest = setTimeout(settle, restMs);
      },
      { passive: true, signal },
    );
  }
  element.addEventListener(
    'scroll',
    () => {
      placed = undefined;
      if (topLine.getIndex() !== undefined) {
        followUnderTop();
      }
      if (
        element.clientWidth !== knownWidth ||
        element.clientHeight !== knownHeight
      ) {
        return;
      }
      if (userScroll || isDragging()) {
        held = findMiddleLine();
      }
      if (!userScroll) return;
      clearTimeout(free);
      free = setTimeout(() => {
        free = undefined;
        if (isMoving()) {
          place('smooth');
        }
      }, freeMs);
    },
    { passive: true, signal },
  );

  return {
    reset: () => {
      place('instant');
    },
    showActive: () => {
      clearTimeout(free);
      free = undefined;
      place('smooth');
    },
    dispose: () => {
      clearTimeout(free);
      clearTimeout(rest);
      resizes.disconnect();
      listening.abort();
      unsubscribeActiveIndex();
      unsubscribeSeek();
      unsubscribeTopLine();
      showEveryLine(getLines());
    },
  };
};
