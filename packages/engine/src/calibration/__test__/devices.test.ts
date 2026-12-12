import { type AudioDevice } from '@musetric/audio/recording';
import { describe, expect, it } from 'vitest';
import { type EngineAudioOutput } from '../../audioOutput/index.js';
import { type EngineAudioSession } from '../../audioSession/engineAudioSession.js';
import { createStore } from '../../common/store.js';
import { initialEngineState } from '../../ownState.js';
import { createCalibrationDevices } from '../devices.js';

// eslint-disable-next-line @typescript-eslint/consistent-type-assertions
const fake = <Type>(value: object): Type => value as Type;

const device = (kind: AudioDevice['kind'], deviceId: string): AudioDevice => ({
  deviceId,
  groupId: deviceId,
  kind,
  label: deviceId,
});

const createStage = () => {
  const store = createStore(initialEngineState);
  const chosen: (string | undefined)[] = [];
  const lost: string[] = [];
  let listed = [
    device('audioinput', 'microphone'),
    device('audiooutput', 'speakers'),
    device('audiooutput', 'headset'),
  ];
  const devices = createCalibrationDevices({
    store,
    audioOutput: fake<EngineAudioOutput>({
      supportsDeviceSelection: true,
      setDeviceId: async (deviceId: string | undefined) => {
        chosen.push(deviceId);
        return Promise.resolve();
      },
    }),
    audioSession: fake<EngineAudioSession>({
      enumerateDevices: async () => Promise.resolve(listed),
    }),
    onDevicePairShown: () => undefined,
    onDeviceLost: (devicePairKey) => {
      lost.push(devicePairKey);
    },
    onActiveDeviceChanged: () => undefined,
  });
  return {
    store,
    devices,
    chosen,
    lost,
    unplug: (deviceId: string) => {
      listed = listed.filter((found) => found.deviceId !== deviceId);
    },
    plug: (deviceId: string) => {
      listed = [...listed, device('audiooutput', deviceId)];
    },
  };
};

describe('createCalibrationDevices', () => {
  it('goes back to the default when the chosen output is gone and stays there when it returns', async () => {
    const stage = createStage();
    stage.store.update((draft) => {
      draft.audioOutputDeviceId = 'headset';
    });
    await stage.devices.refresh();
    expect(stage.store.get().audioOutputDeviceId).toBe('headset');
    expect(stage.lost).toEqual([]);

    stage.unplug('headset');
    await stage.devices.refresh();
    expect(stage.store.get().audioOutputDeviceId).toBeUndefined();
    expect(stage.chosen).toEqual([undefined]);
    expect(stage.lost).toHaveLength(1);

    stage.plug('headset');
    await stage.devices.refresh();
    expect(stage.store.get().audioOutputDeviceId).toBeUndefined();
    expect(stage.chosen).toEqual([undefined]);
    expect(stage.lost).toHaveLength(1);
  });
});
