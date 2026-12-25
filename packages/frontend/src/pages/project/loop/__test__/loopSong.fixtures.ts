import {
  type EngineRange,
  type EngineSeekEvent,
  type EngineSeekOrigin,
  type EngineViewWindow,
} from '@musetric/engine';
import { vi } from 'vitest';

export const settings = { visibleTime: 5, playheadRatio: 0.4 };

type LoopSongState = {
  frameCount: number;
  duration: number;
  range?: EngineRange;
  viewWindow?: EngineViewWindow;
  loopTries: [];
};

const opened: LoopSongState = {
  frameCount: 100_000,
  duration: 100,
  loopTries: [],
};

type Slice = (state: LoopSongState) => unknown;

const createLoopSong = () => {
  let state = opened;
  let position = 0;
  let revision = 0;
  const stateListeners = new Set<() => void>();
  const positionListeners = new Set<(frame: number) => void>();
  const seekListeners = new Set<(event: EngineSeekEvent) => void>();

  const setState = (patch: Partial<LoopSongState>) => {
    state = { ...state, ...patch };
    for (const listener of stateListeners) {
      listener();
    }
  };
  const moveTo = (frame: number) => {
    position = frame;
    for (const listener of positionListeners) {
      listener(frame);
    }
  };

  return {
    setState,
    moveTo,
    seek: (frameIndex: number, origin: EngineSeekOrigin) => {
      moveTo(frameIndex);
      revision += 1;
      for (const listener of seekListeners) {
        listener({ revision, frameIndex, origin });
      }
    },
    engine: {
      opened: { sampleRate: 1000 },
      position: {
        read: () => position,
        subscribe: (listener: (frame: number) => void) => {
          positionListeners.add(listener);
          return () => positionListeners.delete(listener);
        },
      },
      seeks: {
        subscribe: (listener: (event: EngineSeekEvent) => void) => {
          seekListeners.add(listener);
          return () => seekListeners.delete(listener);
        },
      },
      store: {
        get: () => state,
        subscribe: (slice: Slice, listener: (value: unknown) => void) => {
          let last = slice(state);
          const check = () => {
            const next = slice(state);
            if (next !== last) {
              last = next;
              listener(next);
            }
          };
          stateListeners.add(check);
          return () => stateListeners.delete(check);
        },
      },
      view: {
        setViewWindow: (viewWindow: EngineViewWindow | undefined) => {
          setState({ viewWindow });
        },
      },
      player: {
        setRange: (range: EngineRange | undefined) => {
          setState({ range });
        },
        replayRange: vi.fn(async () => Promise.resolve()),
      },
    },
  };
};

export const loopSong = createLoopSong();

const frameMilliseconds = 16;

export const startFrames = () => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
  vi.stubGlobal('requestAnimationFrame', (draw: FrameRequestCallback) =>
    setTimeout(() => {
      draw(performance.now());
    }, frameMilliseconds),
  );
  vi.stubGlobal('cancelAnimationFrame', clearTimeout);
};

export const stopFrames = () => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
};

export const drawFrames = (milliseconds: number) => {
  vi.advanceTimersByTime(milliseconds);
};
