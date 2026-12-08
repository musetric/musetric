import { describe, expect, it } from 'vitest';
import { type EngineAudioSession } from '../../audioSession/engineAudioSession.js';
import {
  type NativeBridge,
  type NativeEvent,
  readNativeEvent,
} from '../bridge.js';
import { createNativeEngineAudioSession } from '../microphone.js';

type Told =
  | { type: 'roundTrip'; microphone: number; latencyFrames: number }
  | { type: 'microphoneLost'; microphone: number; reason: string };

const openMicrophoneTold = async (told: Told[]) => {
  const listeners = new Set<(event: NativeEvent) => void>();
  const tell = (message: Told) => {
    const event = readNativeEvent(message);
    for (const listener of listeners) {
      listener(event);
    }
  };
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
  const bridge = {
    listen: (listener: (event: NativeEvent) => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    openMicrophone: async () => {
      told.forEach(tell);
      return Promise.resolve({
        microphone: 2,
        deviceId: '7',
        latencyFrames: 4800,
      });
    },
  } as unknown as NativeBridge;
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
  const system = {
    prepareNativeInput: async () =>
      Promise.resolve({ model: 'phone', builtInIds: [] }),
  } as unknown as EngineAudioSession;
  const audioSession = createNativeEngineAudioSession(system, bridge, 48_000);
  return { microphone: await audioSession.openMicrophone({}), tell };
};

describe('a microphone of the native engine', () => {
  it('keeps a move of its round trip told before the engine answered the opening', async () => {
    const { microphone } = await openMicrophoneTold([
      { type: 'roundTrip', microphone: 2, latencyFrames: 12_000 },
    ]);

    expect(microphone.exactRoundTripLatency).toBeCloseTo(0.25);
  });

  it('leaves a move of the microphone before it to that one', async () => {
    const stale = {
      type: 'roundTrip' as const,
      microphone: 1,
      latencyFrames: 12_000,
    };
    const { microphone, tell } = await openMicrophoneTold([stale]);
    tell(stale);

    expect(microphone.exactRoundTripLatency).toBeCloseTo(0.1);
  });

  it('is lost when the engine lost it before it answered the opening', async () => {
    const { microphone } = await openMicrophoneTold([
      { type: 'microphoneLost', microphone: 1, reason: 'an older one' },
      { type: 'microphoneLost', microphone: 2, reason: 'it was unplugged' },
    ]);

    await expect(microphone.whenLost?.()).resolves.toBe('it was unplugged');
  });
});
