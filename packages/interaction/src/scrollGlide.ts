const glideMs = { song: 500, user: 300 };
const farMs = 200;
const calmEasing = 'cubic-bezier(0.45, 0.05, 0.35, 1)';
const promptEasing = 'cubic-bezier(0.3, 0.3, 0.35, 1)';

export type GlidePace = 'song' | 'user' | 'instant';

export type ScrollGlide = {
  getOffset: () => number;
  scrollBy: (distance: number, pace: GlidePace) => void;
  dispose: () => void;
};

export const createScrollGlide = (
  element: HTMLElement,
  content: HTMLElement,
): ScrollGlide => {
  let glide: Animation | undefined = undefined;

  const getOffset = (): number =>
    glide?.playState === 'running'
      ? new DOMMatrixReadOnly(getComputedStyle(content).transform).m42
      : 0;

  return {
    getOffset,
    scrollBy: (distance, pace) => {
      const left = getOffset();
      const before = element.scrollTop;
      element.scrollTop = before + distance;
      const start = left + element.scrollTop - before;
      glide?.cancel();
      glide = undefined;
      const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (pace === 'instant' || still || Math.abs(start) < 1) {
        return;
      }
      const farthest = element.clientHeight;
      const from = Math.max(-farthest, Math.min(farthest, start));
      const calm = pace === 'song' && left === 0;
      glide = content.animate(
        [{ transform: `translateY(${from}px)` }, { transform: 'none' }],
        {
          duration: glideMs[pace] + (farMs * Math.abs(from)) / farthest,
          easing: calm ? calmEasing : promptEasing,
        },
      );
    },
    dispose: () => {
      glide?.cancel();
    },
  };
};
