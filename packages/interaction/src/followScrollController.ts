import { freeMs } from './freeTime.js';

const middleShare = 0.5;

type Unsubscribe = () => void;

export type FollowScrollControllerOptions = {
  element: HTMLElement;
  getActiveIndex: () => number;
  subscribeActiveIndex: (callback: () => void) => Unsubscribe;
  subscribeSeek: (callback: () => void) => Unsubscribe;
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
    getLines,
    isMoving,
    isDragging,
  } = options;
  const listening = new AbortController();
  const { signal } = listening;
  let userScroll = false;
  let free: ReturnType<typeof setTimeout> | undefined = undefined;
  let placed: { index: number; scrolled: boolean } | undefined = undefined;
  let held: HeldLine | undefined = undefined;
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

  const place = (behavior: ScrollBehavior) => {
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

  const resizes = new ResizeObserver(() => {
    knownWidth = element.clientWidth;
    knownHeight = element.clientHeight;
    placed = undefined;
    if (!held || isDragging()) return;
    userScroll = false;
    element.scrollTop +=
      (getShare(held.line) - held.share) * element.clientHeight;
  });
  resizes.observe(element);
  for (const child of element.children) {
    resizes.observe(child);
  }

  const unsubscribeActiveIndex = subscribeActiveIndex(() => {
    if (isMoving() && free === undefined) {
      place('smooth');
    }
  });
  const unsubscribeSeek = subscribeSeek(() => {
    place('instant');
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
  element.addEventListener(
    'scroll',
    () => {
      placed = undefined;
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
      resizes.disconnect();
      listening.abort();
      unsubscribeActiveIndex();
      unsubscribeSeek();
    },
  };
};
