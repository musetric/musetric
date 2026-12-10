import { describe, expect, it } from 'vitest';
import { createNativeAudioOutput } from '../audioOutput.js';
import { type NativeBridge } from '../bridge.js';

const createBridge = () => {
  const chosen: (string | undefined)[] = [];
  const refusals: string[] = [];
  const bridge: Pick<NativeBridge, 'chooseOutput'> = {
    chooseOutput: async (deviceId) => {
      const refusal = refusals.shift();
      if (refusal !== undefined) {
        throw new Error(refusal);
      }
      chosen.push(deviceId);
      return Promise.resolve();
    },
  };
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
  return { bridge: bridge as NativeBridge, chosen, refusals };
};

const endpoints: Record<string, string> = {
  'page-speakers': '{0.0.0}.{speakers}',
  'page-headset': '{0.0.0}.{headset}',
};

describe('createNativeAudioOutput', () => {
  it('offers no choice where the system lists no outputs of its own', () => {
    const { bridge } = createBridge();
    expect(
      createNativeAudioOutput(bridge, undefined).supportsDeviceSelection,
    ).toBe(false);
  });

  it('gives the engine the system id of the output the page chose', async () => {
    const { bridge, chosen } = createBridge();
    const output = createNativeAudioOutput(bridge, async (deviceId) =>
      Promise.resolve(endpoints[deviceId]),
    );
    expect(output.supportsDeviceSelection).toBe(true);

    await output.setDeviceId('page-headset');
    expect(output.getDeviceId()).toBe('page-headset');
    await output.setDeviceId(undefined);
    expect(output.getDeviceId()).toBeUndefined();
    expect(chosen).toEqual(['{0.0.0}.{headset}', undefined]);
  });

  it('keeps the output before when the engine refuses the choice', async () => {
    const { bridge, chosen, refusals } = createBridge();
    const output = createNativeAudioOutput(bridge, async (deviceId) =>
      Promise.resolve(endpoints[deviceId]),
    );
    await output.setDeviceId('page-speakers');
    refusals.push('the device is in use');

    await expect(output.setDeviceId('page-headset')).rejects.toThrow(
      'the device is in use',
    );
    expect(output.getDeviceId()).toBe('page-speakers');
    expect(chosen).toEqual(['{0.0.0}.{speakers}']);
  });
});
