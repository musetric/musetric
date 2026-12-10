import { type EngineAudioOutput } from '../audioOutput/index.js';
import { type NativeBridge } from './bridge.js';

const measure = import.meta.env.frontendMeasure === 'true';

export const createNativeAudioOutput = (
  bridge: NativeBridge,
): EngineAudioOutput => {
  let gainDb = 0;
  return {
    getOutputNode: () => {
      throw new Error('The native engine plays through no node of the page');
    },
    measureGain: measure
      ? {
          setDb: (next) => {
            gainDb = next;
            bridge.measure(10 ** (next / 20), false).catch((error: unknown) => {
              console.error('The native engine did not take the gain', error);
            });
          },
          readDb: () => gainDb,
        }
      : undefined,
    supportsDeviceSelection: false,
    decidesOutputChanges: true,
    getDeviceId: () => undefined,
    setDeviceId: async () => Promise.resolve(),
    play: async () => Promise.resolve(),
    attach: async () => Promise.resolve(),
  };
};
