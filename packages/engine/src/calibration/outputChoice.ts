import { type EngineAudioOutput } from '../audioOutput/index.js';
import { type Store } from '../common/store.js';
import {
  type AudioOutputChoice,
  type EngineState,
  getChosenOutputDeviceId,
} from '../state.js';

export type CreateOutputChoiceOptions = {
  store: Store<EngineState>;
  audioOutput: EngineAudioOutput;
};

export type ChooseOutputOptions = {
  deviceId: string | undefined;
  beforeSwitch: () => Promise<void>;
  onSwitched: () => void;
};

export type OutputChoice = {
  choose: (options: ChooseOutputOptions) => Promise<void>;
  reset: () => Promise<void>;
};

export const createOutputChoice = (
  options: CreateOutputChoiceOptions,
): OutputChoice => {
  const { store, audioOutput } = options;
  let switches = Promise.resolve();

  const switchInTurn = async (change: () => Promise<void>) => {
    const switched = switches.then(change);
    switches = switched.catch(() => undefined);
    return switched;
  };

  const follow = async (choice: AudioOutputChoice, onSwitched: () => void) => {
    const isLast = () => store.get().audioOutputChoice === choice;
    if (!isLast()) {
      return;
    }
    const { deviceId } = choice;
    try {
      if (store.get().audioOutputDeviceId !== deviceId) {
        await audioOutput.setDeviceId(deviceId);
        store.update((draft) => {
          draft.audioOutputDeviceId = deviceId;
        });
        onSwitched();
      }
    } catch (error) {
      console.error('Failed to select audio output', error);
      if (isLast()) {
        store.update((draft) => {
          draft.calibrationError = 'output';
        });
      }
    }
    if (isLast()) {
      store.update((draft) => {
        draft.audioOutputChoice = undefined;
      });
    }
  };

  return {
    choose: async (choosing) => {
      const { deviceId, beforeSwitch, onSwitched } = choosing;
      if (getChosenOutputDeviceId(store.get()) === deviceId) {
        return;
      }
      const choice = { deviceId };
      store.update((draft) => {
        draft.calibrationError = undefined;
        draft.audioOutputChoice = choice;
      });
      try {
        await beforeSwitch();
      } finally {
        await switchInTurn(async () => follow(choice, onSwitched));
      }
    },
    reset: async () =>
      switchInTurn(async () => {
        if (store.get().audioOutputDeviceId !== undefined) {
          return;
        }
        try {
          await audioOutput.setDeviceId(undefined);
        } catch (error) {
          console.error('Failed to reset audio output', error);
        }
      }),
  };
};
