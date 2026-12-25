import { type EngineRange, type EngineViewWindow } from '@musetric/engine';
import { engine } from '../../../engine/engine.js';
import { useSettingsStore } from '../settings/store.js';

const targetFill = 1 / 2;
const fixedSidePixels = 34;
const minFill = 1 / 3;
const maxFill = 2 / 3;
const minMarginRatio = 1 / 6;
const followMilliseconds = 450;
const glideMilliseconds = 500;
const showMilliseconds = 350;
const farViews = 7;
const nearViews = 1;

const easeOut = (share: number) => 1 - (1 - share) ** 3;
const easeInOut = (share: number) =>
  share < 0.5 ? 4 * share ** 3 : 1 - (2 - 2 * share) ** 3 / 2;
const mix = (from: number, to: number, share: number) =>
  from + (to - from) * share;

const getFollowWindow = (): EngineViewWindow => {
  const { visibleTime, playheadRatio } = useSettingsStore.getState();
  const frameCount = visibleTime * engine.opened.sampleRate;
  return {
    startFrame: Math.round(engine.position.read() - playheadRatio * frameCount),
    frameCount: Math.round(frameCount),
  };
};

const centerOn = (
  range: EngineRange,
  frameCount: number,
): EngineViewWindow => ({
  startFrame: Math.round((range.fromFrame + range.toFrame - frameCount) / 2),
  frameCount: Math.round(frameCount),
});

const centerAtTargetFill = (range: EngineRange) =>
  centerOn(range, (range.toFrame - range.fromFrame) / targetFill);

const fillWidth = (range: EngineRange, width: number) => {
  const inside = Math.max(1, width - 2 * fixedSidePixels);
  return centerOn(range, ((range.toFrame - range.fromFrame) * width) / inside);
};

const getFollowingWindow = (
  range: EngineRange,
  current: EngineViewWindow | undefined,
): EngineViewWindow | undefined => {
  if (!current) {
    return centerAtTargetFill(range);
  }
  const fill = (range.toFrame - range.fromFrame) / current.frameCount;
  if (fill < minFill || fill > maxFill) {
    return centerAtTargetFill(range);
  }
  const margin = current.frameCount * minMarginRatio;
  const inside =
    range.fromFrame >= current.startFrame + margin &&
    range.toFrame <= current.startFrame + current.frameCount - margin;
  return inside ? undefined : centerOn(range, current.frameCount);
};

const mixWindows = (
  from: EngineViewWindow,
  to: EngineViewWindow,
  share: number,
): EngineViewWindow => {
  const frameCount =
    from.frameCount * (to.frameCount / from.frameCount) ** share;
  const center = mix(
    from.startFrame + from.frameCount / 2,
    to.startFrame + to.frameCount / 2,
    share,
  );
  return {
    startFrame: Math.round(center - frameCount / 2),
    frameCount: Math.round(frameCount),
  };
};

const bringNear = (
  from: EngineViewWindow,
  to: EngineViewWindow,
): EngineViewWindow => {
  const center = to.startFrame + (to.frameCount - from.frameCount) / 2;
  const distance = from.startFrame - center;
  const narrower = Math.min(from.frameCount, to.frameCount);
  if (Math.abs(distance) <= farViews * narrower) {
    return from;
  }
  const near = Math.sign(distance) * nearViews * narrower;
  return { ...from, startFrame: Math.round(center + near) };
};

const getWindowNow = () => engine.store.get().viewWindow ?? getFollowWindow();

const toRatio = (frame: number, view: EngineViewWindow) =>
  (frame - view.startFrame) / view.frameCount;

const createLoopView = () => {
  let animation: number | undefined = undefined;
  let glidingRange: EngineRange | undefined = undefined;

  const getSeenRange = () => glidingRange ?? engine.store.get().range;

  const stop = () => {
    if (animation !== undefined) {
      cancelAnimationFrame(animation);
    }
    animation = undefined;
    glidingRange = undefined;
  };

  const run = (
    milliseconds: number,
    isOver: () => boolean,
    draw: (share: number) => void,
  ) => {
    const started = performance.now();
    const step = (now: number) => {
      if (isOver()) {
        stop();
        return;
      }
      const share = Math.min(1, Math.max(0, now - started) / milliseconds);
      if (share < 1) {
        animation = requestAnimationFrame(step);
      } else {
        stop();
      }
      draw(share);
    };
    animation = requestAnimationFrame(step);
  };

  const isLoopClosed = () => engine.store.get().range === undefined;
  const isWindowGone = () => engine.store.get().viewWindow === undefined;

  const easeTo = (to: EngineViewWindow) => {
    const from = getWindowNow();
    run(followMilliseconds, isLoopClosed, (share) => {
      engine.view.setViewWindow(mixWindows(from, to, easeOut(share)));
    });
  };

  return {
    getWindow: getWindowNow,
    getSeenRange,
    isRunning: () => animation !== undefined,
    stop,
    getCursorFrame: (frameIndex: number): number => {
      const { range } = engine.store.get();
      if (!glidingRange || !range) {
        return frameIndex;
      }
      const played = Math.max(0, frameIndex - range.fromFrame);
      return Math.min(glidingRange.toFrame, glidingRange.fromFrame + played);
    },
    setWindow: (view: EngineViewWindow) => {
      stop();
      engine.view.setViewWindow(view);
    },
    follow: (range: EngineRange) => {
      stop();
      const to = getFollowingWindow(range, engine.store.get().viewWindow);
      if (to) {
        easeTo(to);
      }
    },
    fill: (range: EngineRange, width: number) => {
      stop();
      easeTo(fillWidth(range, width));
    },
    glideTo: (range: EngineRange) => {
      const seen = getSeenRange() ?? range;
      const from = getWindowNow();
      const to = centerAtTargetFill(range);
      stop();
      glidingRange = seen;
      run(glideMilliseconds, isLoopClosed, (progress) => {
        const share = easeInOut(progress);
        const view = mixWindows(from, to, share);
        const place = (edge: keyof EngineRange) =>
          view.startFrame +
          view.frameCount *
            mix(toRatio(seen[edge], from), toRatio(range[edge], to), share);
        if (progress < 1) {
          glidingRange = {
            fromFrame: place('fromFrame'),
            toFrame: place('toFrame'),
          };
        }
        engine.view.setViewWindow(view);
      });
    },
    show: (to: EngineViewWindow, onShown?: () => void) => {
      const from = bringNear(getWindowNow(), to);
      stop();
      engine.view.setViewWindow(from);
      run(showMilliseconds, isWindowGone, (share) => {
        engine.view.setViewWindow(mixWindows(from, to, easeOut(share)));
        if (share === 1) {
          onShown?.();
        }
      });
    },
    leave: () => {
      stop();
      const { viewWindow: from } = engine.store.get();
      if (!from) {
        return;
      }
      run(followMilliseconds, isWindowGone, (share) => {
        engine.view.setViewWindow(
          share < 1
            ? mixWindows(from, getFollowWindow(), easeOut(share))
            : undefined,
        );
      });
    },
  };
};

export const loopView = createLoopView();
