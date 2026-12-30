import { type AudioDevice } from '@musetric/audio/recording';
import { waitWithTimeout } from '@musetric/utils/cross/waitWithTimeout';
import { type EngineAudioOutput } from '../audioOutput/index.js';
import { type EngineAudioSession } from '../audioSession/engineAudioSession.js';
import { type Store } from '../common/store.js';
import { type EngineStoreState } from '../ownState.js';
import { type EnginePlayer } from '../player/index.js';
import { createRouteDevices, listReadLimitMs } from './devices.js';
import { createOutputChoice } from './outputChoice.js';
import { type BeginRun, createRouteRuns } from './runs.js';
import { type RouteChange } from './table.js';

export type EngineRoute = {
  chooseInput: (deviceId: string | undefined) => Promise<void>;
  chooseOutput: (deviceId: string | undefined) => Promise<void>;
  refresh: () => Promise<AudioDevice[]>;
  begin: BeginRun;
};

export type EngineRouteRuns = EngineRoute & {
  answerBreak: (sinceMs: number) => Promise<void>;
  onPairShown: (listener: (devicePairKey: string) => void) => void;
  onPairRestored: (listener: () => void) => void;
  start: (leaveRoute: EnginePlayer['leaveRoute']) => void;
};

export type CreateEngineRouteOptions = {
  store: Store<EngineStoreState>;
  audioOutput: EngineAudioOutput;
  audioSession: EngineAudioSession;
};

export const createEngineRoute = (
  options: CreateEngineRouteOptions,
): EngineRouteRuns => {
  const { store, audioOutput, audioSession } = options;
  const runs = createRouteRuns(store);
  const outputChoice = createOutputChoice({ store, audioOutput });
  const pairListeners: ((devicePairKey: string) => void)[] = [];
  const restoredListeners: (() => void)[] = [];
  let leaveRoute: EnginePlayer['leaveRoute'] | undefined = undefined;

  const meet = async (change: RouteChange) => {
    console.info(
      `The ${change.device} in use is ${change.became === 'gone' ? 'gone' : 'taken over'}`,
    );
    if (runs.meet(change)) {
      await leaveRoute?.();
    }
  };

  const devices = createRouteDevices({
    store,
    outputTellsItself: audioOutput.listenRoute !== undefined,
    supportsDeviceSelection: audioOutput.supportsDeviceSelection,
    audioSession,
    resetOutput: outputChoice.reset,
    onChanged: (change) => {
      void meet(change);
    },
    onPairShown: (devicePairKey) => {
      for (const listener of pairListeners) {
        listener(devicePairKey);
      }
      for (const listener of restoredListeners) {
        listener();
      }
    },
  });

  return {
    begin: (run, ways) => {
      const started = runs.begin(run, ways);
      return {
        ...started,
        askStopped: async () => {
          if (!started.isStopped()) {
            await waitWithTimeout(devices.refresh(), listReadLimitMs);
          }
          return started.isStopped();
        },
      };
    },
    chooseInput: async (deviceId) => {
      if (store.get().microphoneDeviceId === deviceId) {
        return;
      }
      store.update((draft) => {
        draft.calibrationError = undefined;
      });
      await meet({ device: 'microphone', became: 'takenOver' });
      store.update((draft) => {
        draft.microphoneDeviceId = deviceId;
      });
      devices.followInputChoice();
      await devices.refresh();
    },
    chooseOutput: async (deviceId) =>
      outputChoice.choose({
        deviceId,
        beforeSwitch: async () =>
          meet({ device: 'output', became: 'takenOver' }),
        onSwitched: devices.followOutputChoice,
      }),
    refresh: devices.refresh,
    answerBreak: async (sinceMs) => {
      const change = await devices.readOutputBreak(sinceMs);
      if (change === 'gone' || (change === 'hidden' && !runs.hears())) {
        await meet({ device: 'output', became: 'gone' });
      }
    },
    onPairShown: (listener) => {
      pairListeners.push(listener);
    },
    onPairRestored: (listener) => {
      restoredListeners.push(listener);
    },
    start: (leave) => {
      leaveRoute = leave;
      audioOutput.listenRoute?.((change) => {
        if (change.device === 'microphone') {
          devices.forgetInput();
        }
        void meet(change);
      });
      devices.start();
    },
  };
};
