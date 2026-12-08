import { assertDefined } from '@musetric/utils';
import {
  type EngineAudioSession,
  type EngineMicrophone,
  type EngineMicrophoneRequest,
} from '../audioSession/engineAudioSession.js';
import { type CapturedChunkListener } from '../audioSession/timedMicrophone.js';
import { type NativeBridge } from './bridge.js';
import { tapNativeInput } from './tap.js';

const measure = import.meta.env.frontendMeasure === 'true';

export const createNativeEngineAudioSession = (
  system: EngineAudioSession,
  bridge: NativeBridge,
  sampleRate: number,
  onTapped?: CapturedChunkListener,
): EngineAudioSession => {
  let opened: EngineMicrophone | undefined = undefined;

  const openMicrophone = async (request: EngineMicrophoneRequest) => {
    const prepare = assertDefined(
      system.prepareNativeInput,
      'The system prepares no input for the native engine',
    );
    const { model, builtInIds, ids } = await prepare();
    if (measure && onTapped) {
      await tapNativeInput(onTapped);
    }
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
  };

  const closeMicrophone = (microphone: EngineMicrophone) => {
    if (microphone !== opened) {
      return;
    }
    opened = undefined;
    bridge.closeMicrophone().catch((error: unknown) => {
      console.error('The native engine did not close its microphone', error);
    });
  };

  return {
    ...system,
    openMicrophone,
    closeMicrophone,
    ...(measure &&
      onTapped && {
        openMeasureCapture: async () => {
          if (opened) {
            return () => undefined;
          }
          const microphone = await openMicrophone({});
          return () => {
            closeMicrophone(microphone);
          };
        },
      }),
  };
};
