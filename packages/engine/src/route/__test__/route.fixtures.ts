import { type EngineAudioOutput } from '../../audioOutput/index.js';
import { type EngineAudioSession } from '../../audioSession/engineAudioSession.js';
import { type Store } from '../../common/store.js';
import { type EngineStoreState } from '../../ownState.js';
import { createEngineRoute, type EngineRouteRuns } from '../index.js';
import { type RouteChange } from '../table.js';

// eslint-disable-next-line @typescript-eslint/consistent-type-assertions
const fake = <Type>(value: object): Type => value as Type;

export type StageRouteOptions = {
  store: Store<EngineStoreState>;
  audioOutput?: Partial<EngineAudioOutput>;
  audioSession?: Partial<EngineAudioSession>;
};

export const createStageRoute = (options: StageRouteOptions): EngineRouteRuns =>
  createEngineRoute({
    store: options.store,
    audioOutput: fake<EngineAudioOutput>({
      supportsDeviceSelection: false,
      setDeviceId: async () => Promise.resolve(),
      ...options.audioOutput,
    }),
    audioSession: fake<EngineAudioSession>({
      enumerateDevices: async () => Promise.resolve([]),
      subscribeDevices: () => () => undefined,
      ...options.audioSession,
    }),
  });

export type ToldRoute = {
  listenRoute: NonNullable<EngineAudioOutput['listenRoute']>;
  tell: (change: RouteChange) => void;
};

export const createToldRoute = (): ToldRoute => {
  const listeners = new Set<(change: RouteChange) => void>();
  return {
    listenRoute: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    tell: (change) => {
      for (const listener of listeners) {
        listener(change);
      }
    },
  };
};
