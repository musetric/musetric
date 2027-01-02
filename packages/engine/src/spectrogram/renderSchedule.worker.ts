import {
  type AnimationFrames,
  createAnimationFrameLoop,
} from '@musetric/utils/cross/animationFrameLoop';
import { createRetryWake } from './retryWake.worker.js';

type RenderScheduleOptions = {
  render: () => Promise<void>;
  isPlaying: () => boolean;
  isRendering: () => boolean;
  needsFill: () => boolean;
  nextRetryAt: (now: number) => number | undefined;
  frames?: AnimationFrames;
  pageVisible: boolean;
};

export const createRenderSchedule = (options: RenderScheduleOptions) => {
  const { render, isPlaying, isRendering, needsFill, nextRetryAt, frames } =
    options;
  let { pageVisible } = options;
  let mounted = false;
  let renderRequest = 0;
  const renderLoop = createAnimationFrameLoop(render, frames);
  const fillLoop = createAnimationFrameLoop(async () => {
    if (isPlaying()) {
      return false;
    }
    if (isRendering()) {
      return true;
    }
    const request = renderRequest;
    await render();
    return request !== renderRequest || needsFill();
  });
  const renderPaused = () => {
    renderRequest += 1;
    if (!pageVisible) {
      return;
    }
    fillLoop.start();
  };
  const retryWake = createRetryWake({
    canRender: () => pageVisible && mounted && !isPlaying(),
    nextRetryAt,
    render: renderPaused,
  });
  const renderIfVisible = async () => {
    if (!pageVisible) {
      return;
    }
    await render();
  };

  return {
    retryWake,
    renderIfVisible,
    requestIfPaused: () => {
      if (!isPlaying()) {
        renderPaused();
      }
    },
    mounted: () => {
      mounted = true;
      if (pageVisible) {
        if (isPlaying()) {
          renderLoop.start();
        } else if (needsFill()) {
          fillLoop.start();
        }
      }
      retryWake.schedule();
    },
    unmounted: () => {
      mounted = false;
      retryWake.cancel();
      renderLoop.stop();
      fillLoop.stop();
    },
    setPlaying: () => {
      if (isPlaying()) {
        retryWake.cancel();
        if (pageVisible) {
          renderLoop.start();
        }
        return;
      }
      renderLoop.stop();
      renderPaused();
      retryWake.schedule();
    },
    setPageVisible: (visible: boolean) => {
      if (pageVisible === visible) {
        return;
      }
      pageVisible = visible;
      if (!pageVisible) {
        renderLoop.stop();
        fillLoop.stop();
        retryWake.cancel();
        return;
      }
      if (!mounted) {
        return;
      }
      if (isPlaying()) {
        void renderIfVisible();
        renderLoop.start();
      } else {
        renderPaused();
      }
      retryWake.schedule();
    },
  };
};
