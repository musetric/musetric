import { freeMs } from './freeTime.js';
import { createScrollGlide, type GlidePace } from './scrollGlide.js';

const middleShare = 0.5;
const returnMs = 500;

type Unsubscribe = () => void;

export type FollowScrollControllerOptions = {
  element: HTMLElement;
  content: HTMLElement;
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
  showLine: (index: number) => void;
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
    content,
    getActiveIndex,
    subscribeActiveIndex,
    subscribeSeek,
    getLines,
    isMoving,
    isDragging,
  } = options;
  const listening = new AbortController();
  const { signal } = listening;
  const glide = createScrollGlide(element, content);
  let userScroll = false;
  let free: ReturnType<typeof setTimeout> | undefined = undefined;
  let placed: { index: number; scrolled: boolean } | undefined = undefined;
  let held: HeldLine | undefined = undefined;
  let shownAt = -returnMs;
  let knownWidth = element.clientWidth;
  let knownHeight = element.clientHeight;

  const getRestingTop = (line: HTMLElement): number =>
    line.getBoundingClientRect().top -
    element.getBoundingClientRect().top -
    glide.getOffset();

  const getShare = (line: HTMLElement): number =>
    (getRestingTop(line) + line.offsetHeight / 2) / element.offsetHeight;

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

  const place = (index: number, pace: GlidePace) => {
    if (pace !== 'song' && placed?.index === index) {
      if (placed.scrolled) {
        userScroll = false;
      }
      return;
    }
    placed = undefined;
    const line = index < 0 ? undefined : getLines().at(index);
    if (!line) return;
    const share = getShare(line);
    const scrolled = getRestingTop(line) < 0 || share > middleShare;
    held = { line, share: scrolled ? middleShare : share };
    if (scrolled) {
      userScroll = false;
      glide.scrollBy((share - middleShare) * element.offsetHeight, pace);
    } else if (pace === 'user') {
      glide.scrollBy(0, pace);
    }
    if (pace !== 'song') {
      placed = { index, scrolled };
    }
  };

  const followSong = () => {
    const returned = performance.now() - shownAt < returnMs;
    place(getActiveIndex(), returned ? 'instant' : 'song');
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
      followSong();
    }
  });
  const unsubscribeSeek = subscribeSeek(() => {
    place(getActiveIndex(), 'user');
  });
  document.addEventListener(
    'visibilitychange',
    () => {
      if (document.visibilityState === 'visible') {
        shownAt = performance.now();
      }
    },
    { signal },
  );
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
          followSong();
        }
      }, freeMs);
    },
    { passive: true, signal },
  );

  return {
    reset: () => {
      place(getActiveIndex(), 'instant');
    },
    showActive: () => {
      clearTimeout(free);
      free = undefined;
      place(getActiveIndex(), 'user');
    },
    showLine: (index) => {
      place(index, 'user');
    },
    dispose: () => {
      clearTimeout(free);
      resizes.disconnect();
      listening.abort();
      glide.dispose();
      unsubscribeActiveIndex();
      unsubscribeSeek();
    },
  };
};
