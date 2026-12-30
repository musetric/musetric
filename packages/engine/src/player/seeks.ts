import { nextNumber } from '@musetric/utils';

export type EngineSeekOrigin =
  | 'hold'
  | 'playbackEnd'
  | 'player'
  | 'playerProgress'
  | 'playhead'
  | 'spectrogramVisualization'
  | 'subtitle'
  | 'system'
  | 'tracksVisualization';

export type EngineSeekEvent = {
  revision: number;
  frameIndex: number;
  origin: EngineSeekOrigin;
};

export type EngineSeekListener = (seekEvent: EngineSeekEvent) => void;

export type EngineSeeks = {
  read: () => EngineSeekEvent;
  subscribe: (listener: EngineSeekListener) => () => void;
};

export type EngineSeeksWriter = EngineSeeks & {
  push: (frameIndex: number, origin: EngineSeekOrigin) => void;
  follow: (seekEvent: EngineSeekEvent) => void;
};

export const createEngineSeeks = (): EngineSeeksWriter => {
  let seekEvent: EngineSeekEvent = {
    revision: 0,
    frameIndex: 0,
    origin: 'player',
  };
  const listeners = new Set<EngineSeekListener>();
  const follow = (next: EngineSeekEvent) => {
    seekEvent = next;
    for (const listener of listeners) {
      listener(seekEvent);
    }
  };
  return {
    read: () => seekEvent,
    push: (frameIndex, origin) => {
      follow({
        revision: nextNumber(seekEvent.revision),
        frameIndex,
        origin,
      });
    },
    follow,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
};

export const watchPlace = (
  seeks: EngineSeeks,
  isPlayedAnew: () => boolean,
): (() => boolean) => {
  const { revision } = seeks.read();
  return () => seeks.read().revision === revision && !isPlayedAnew();
};
