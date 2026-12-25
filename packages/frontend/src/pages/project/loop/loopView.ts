import {
  type EngineSeekEvent,
  type EngineSeekOrigin,
  type EngineViewWindow,
} from '@musetric/engine';
import { engine } from '../../../engine/engine.js';
import { type PieceEdge } from '../piece/pieceModel.js';
import { useSettingsStore } from '../settings/store.js';
import { edgePreviewSeconds } from './loopRange.js';

const glideMilliseconds = 500;
const showMilliseconds = 350;
const lookMilliseconds = 200;
const leastGlideShare = 0.01;
const mostLookRatio = 0.9;
const mostLagShare = 0.2;
const farViews = 7;
const nearViews = 1;
const commandOrigins: readonly EngineSeekOrigin[] = ['player', 'playbackEnd'];

const easeOut = (share: number) => 1 - (1 - share) ** 3;
const easeInOut = (share: number) =>
  share < 0.5 ? 4 * share ** 3 : 1 - (2 - 2 * share) ** 3 / 2;

const getSongWindow = (frame: number): EngineViewWindow => {
  const { visibleTime, playheadRatio } = useSettingsStore.getState();
  const frameCount = visibleTime * engine.opened.sampleRate;
  return { startFrame: frame - playheadRatio * frameCount, frameCount };
};

const getHome = () => getSongWindow(engine.position.read());

const getCenter = (view: EngineViewWindow) =>
  view.startFrame + view.frameCount / 2;

const centerOn = (center: number, frameCount: number): EngineViewWindow => ({
  startFrame: center - frameCount / 2,
  frameCount,
});

const bringNear = (
  from: EngineViewWindow,
  to: EngineViewWindow,
): EngineViewWindow => {
  const distance = getCenter(from) - getCenter(to);
  const narrower = Math.min(from.frameCount, to.frameCount);
  return Math.abs(distance) <= farViews * narrower
    ? from
    : centerOn(
        getCenter(to) + Math.sign(distance) * nearViews * narrower,
        from.frameCount,
      );
};

const getEdgeWindow = (edge: PieceEdge, frame: number): EngineViewWindow => {
  const { visibleTime, playheadRatio } = useSettingsStore.getState();
  const view = getSongWindow(frame);
  const ahead = Math.min(
    Math.max(0, mostLookRatio - playheadRatio),
    edgePreviewSeconds / visibleTime,
  );
  return edge === 'from'
    ? view
    : { ...view, startFrame: view.startFrame - ahead * view.frameCount };
};

type Way = {
  getEnd: () => EngineViewWindow;
  milliseconds: number;
  ease: (share: number) => number;
  onEnd?: () => void;
};

type Glide = Way & {
  started: number;
  shift: number;
  frameCount: number;
};

const createLoopView = () => {
  let owner: 'song' | 'place' | 'hand' = 'song';
  let glide: Glide | undefined = undefined;
  let animation: number | undefined = undefined;
  let lineStays = true;
  let looked: EngineViewWindow | undefined = undefined;
  let seekedFrom = 0;
  let position = 0;

  const getWindow = () => engine.store.get().viewWindow ?? getHome();

  const setWindow = (view: EngineViewWindow) => {
    engine.view.setViewWindow({
      startFrame: Math.round(view.startFrame),
      frameCount: Math.round(view.frameCount),
    });
  };

  const draw = () => {
    animation = undefined;
    if (!glide) {
      return;
    }
    const { started, shift, frameCount } = glide;
    const { getEnd, milliseconds, ease, onEnd } = glide;
    const end = getEnd();
    const passed = Math.max(0, performance.now() - started);
    const share = Math.min(1, passed / milliseconds);
    const left = 1 - ease(share);
    setWindow(
      centerOn(
        getCenter(end) + shift * left,
        end.frameCount * (frameCount / end.frameCount) ** left,
      ),
    );
    if (share < 1) {
      animation = requestAnimationFrame(draw);
      return;
    }
    glide = undefined;
    onEnd?.();
  };

  const go = (from: EngineViewWindow, way: Way) => {
    const end = way.getEnd();
    const near = bringNear(from, end);
    glide = {
      ...way,
      started: performance.now(),
      shift: getCenter(near) - getCenter(end),
      frameCount: near.frameCount,
    };
    setWindow(near);
    animation ??= requestAnimationFrame(draw);
  };

  const beHome = () => {
    owner = 'song';
    glide = undefined;
    lineStays = true;
    engine.view.setViewWindow(undefined);
  };

  const goHome = (from: EngineViewWindow) => {
    owner = 'song';
    go(from, {
      getEnd: getHome,
      milliseconds: glideMilliseconds,
      ease: easeInOut,
      onEnd: beHome,
    });
  };

  const take = (by: 'place' | 'hand', view: EngineViewWindow) => {
    owner = by;
    glide = undefined;
    lineStays = false;
    looked = undefined;
    setWindow(view);
  };

  const keepNear = (view: EngineViewWindow, end: EngineViewWindow) => {
    if (!looked) {
      return view;
    }
    const mostLag = Math.max(
      mostLagShare * end.frameCount,
      Math.abs(view.startFrame - looked.startFrame),
    );
    const lag = view.startFrame - end.startFrame;
    return {
      ...view,
      startFrame: end.startFrame + Math.min(mostLag, Math.max(-mostLag, lag)),
    };
  };

  const followSeek = (event: EngineSeekEvent) => {
    const from = engine.store.get().viewWindow ?? getSongWindow(seekedFrom);
    seekedFrom = position;
    if (
      owner !== 'song' ||
      !engine.store.get().range ||
      !commandOrigins.includes(event.origin)
    ) {
      return;
    }
    const distance = Math.abs(getHome().startFrame - from.startFrame);
    if (glide || distance > leastGlideShare * from.frameCount) {
      goHome(from);
    }
  };

  return {
    getWindow,
    getSongWindow: getHome,
    getPlaceWindow: () =>
      owner === 'place' ? engine.store.get().viewWindow : undefined,
    getCursorRatio: (): number => {
      if (lineStays) {
        return useSettingsStore.getState().playheadRatio;
      }
      const { startFrame, frameCount } = getWindow();
      return (engine.position.read() - startFrame) / frameCount;
    },
    hold: () => {
      take('hand', getWindow());
    },
    pan: (views: number) => {
      const { startFrame, frameCount } = getWindow();
      take('hand', { startFrame: startFrame + views * frameCount, frameCount });
    },
    lookAt: (edge: PieceEdge, frame: number) => {
      const end = getEdgeWindow(edge, frame);
      const view = keepNear(getWindow(), end);
      take('hand', view);
      looked = end;
      go(view, {
        getEnd: () => end,
        milliseconds: lookMilliseconds,
        ease: easeOut,
      });
    },
    show: (to: EngineViewWindow, onShown?: () => void) => {
      const view = getWindow();
      take('place', view);
      go(view, {
        getEnd: () => to,
        milliseconds: showMilliseconds,
        ease: easeOut,
        onEnd: onShown,
      });
    },
    movePlace: (view: EngineViewWindow) => {
      take('place', view);
    },
    comeHome: () => {
      if (owner !== 'song') {
        goHome(getWindow());
      }
    },
    follow: (): (() => void) => {
      position = engine.position.read();
      seekedFrom = position;
      const unsubscribes = [
        engine.position.subscribe((frame) => {
          seekedFrom = position;
          position = frame;
        }),
        engine.seeks.subscribe(followSeek),
      ];
      return () => {
        for (const unsubscribe of unsubscribes) {
          unsubscribe();
        }
        beHome();
      };
    },
  };
};

export const loopView = createLoopView();
