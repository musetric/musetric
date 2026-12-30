import { type EngineAudioOutput } from '../audioOutput/index.js';
import { type EngineAudioSession } from '../audioSession/engineAudioSession.js';
import { type NativeBridge } from './bridge.js';

const measure = import.meta.env.frontendMeasure === 'true';

export const createNativeAudioOutput = (
  bridge: NativeBridge,
  findNativeOutput: EngineAudioSession['findNativeOutput'],
): EngineAudioOutput => {
  let deviceId: string | undefined = undefined;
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
    supportsDeviceSelection: findNativeOutput !== undefined,
    listenRoute: (listener) =>
      bridge.listen((event) => {
        if (event.type === 'routeChanged') {
          listener({ device: event.device, became: event.became });
        }
      }),
    getDeviceId: () => deviceId,
    setDeviceId: async (next) => {
      await bridge.chooseOutput(
        next === undefined ? undefined : await findNativeOutput?.(next),
      );
      deviceId = next;
    },
    play: async () => Promise.resolve(),
    attach: async () => Promise.resolve(),
  };
};
