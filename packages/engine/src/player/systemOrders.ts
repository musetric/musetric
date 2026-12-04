import { type Store } from '../common/store.js';
import { type EngineStoreState } from '../ownState.js';
import { isPlaying } from '../state.js';
import { type EnginePositionWriter } from './position.js';
import { type PlayerInboundMethods } from './protocol.cross.js';
import { type EngineSeeksWriter } from './seeks.js';

export type PlayingReply = Parameters<PlayerInboundMethods['setPlaying']>[0];

export type SystemOrders = {
  readPauses: () => number;
  followPlace: (reply: PlayingReply) => void;
  followStart: () => void;
};

export type CreateSystemOrdersOptions = {
  store: Store<EngineStoreState>;
  position: EnginePositionWriter;
  seeks: EngineSeeksWriter;
  followCycle: () => void;
  onSystemSeek: (frameIndex: number) => void;
};

export const createSystemOrders = (
  options: CreateSystemOrdersOptions,
): SystemOrders => {
  const { store, position, seeks, followCycle, onSystemSeek } = options;
  let pauses = 0;

  return {
    readPauses: () => pauses,
    followPlace: (reply) => {
      const { revision, frameIndex } = reply;
      pauses = reply.pauses;
      if (revision <= seeks.read().revision) {
        return;
      }
      position.write(frameIndex);
      seeks.follow({ revision, frameIndex, origin: 'system' });
      onSystemSeek(frameIndex);
    },
    followStart: () => {
      store.update((state) => {
        state.outputClosed = false;
      });
      if (!isPlaying(store.get())) {
        followCycle();
      }
    },
  };
};
