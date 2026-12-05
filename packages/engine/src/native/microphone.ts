import { assertDefined } from '@musetric/utils';
import {
  type EngineAudioSession,
  type EngineMicrophone,
} from '../audioSession/engineAudioSession.js';
import { type NativeBridge } from './bridge.js';

export const createNativeEngineAudioSession = (
  system: EngineAudioSession,
  bridge: NativeBridge,
  sampleRate: number,
): EngineAudioSession => {
  let opened: EngineMicrophone | undefined = undefined;

  return {
    ...system,
    openMicrophone: async (request) => {
      const prepare = assertDefined(
        system.prepareNativeInput,
        'The system prepares no input for the native engine',
      );
      const { model, builtInIds, ids } = await prepare();
      const input = await bridge.openMicrophone(
        ids ? ids.toNative(request.deviceId) : request.deviceId,
        { model, builtInIds },
      );
      const deviceId = ids ? ids.toPage(input.deviceId) : input.deviceId;
      const microphone: EngineMicrophone = {
        getSettings: () => ({ deviceId }),
        getMeasuredInputLatency: () => undefined,
        whenInputLatencyMeasured: async () => Promise.resolve(),
        exactRoundTripLatency: input.latencyFrames / sampleRate,
        createSource: () => {
          throw new Error('The native engine hears its microphone itself');
        },
      };
      opened = microphone;
      return microphone;
    },
    closeMicrophone: (microphone) => {
      if (microphone !== opened) {
        return;
      }
      opened = undefined;
      bridge.closeMicrophone().catch((error: unknown) => {
        console.error('The native engine did not close its microphone', error);
      });
    },
  };
};
