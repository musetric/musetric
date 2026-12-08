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

type OpenedMicrophone = {
  number: number;
  microphone: EngineMicrophone;
  move: (roundTripLatency: number) => void;
};

type Move = { microphone: number; roundTripLatency: number };

export const createNativeEngineAudioSession = (
  system: EngineAudioSession,
  bridge: NativeBridge,
  sampleRate: number,
  onTapped?: CapturedChunkListener,
): EngineAudioSession => {
  let opened: OpenedMicrophone | undefined = undefined;
  let unanswered: Move | undefined = undefined;
  bridge.listen((event) => {
    if (event.type !== 'roundTrip') {
      return;
    }
    const roundTripLatency = event.latencyFrames / sampleRate;
    if (opened?.number === event.microphone) {
      opened.move(roundTripLatency);
      return;
    }
    unanswered = { microphone: event.microphone, roundTripLatency };
  });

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
    const moved =
      unanswered?.microphone === input.microphone
        ? unanswered.roundTripLatency
        : undefined;
    unanswered = undefined;
    const deviceId = ids ? ids.toPage(input.deviceId) : input.deviceId;
    const roundTripListeners = new Set<() => void>();
    const microphone: EngineMicrophone = {
      getSettings: () => ({ deviceId }),
      getMeasuredInputLatency: () => undefined,
      whenInputLatencyMeasured: async () => Promise.resolve(),
      exactRoundTripLatency: moved ?? input.latencyFrames / sampleRate,
      subscribeRoundTrip: (listener) => {
        roundTripListeners.add(listener);
        return () => {
          roundTripListeners.delete(listener);
        };
      },
      createSource: () => {
        throw new Error('The native engine hears its microphone itself');
      },
    };
    opened = {
      number: input.microphone,
      microphone,
      move: (roundTripLatency) => {
        microphone.exactRoundTripLatency = roundTripLatency;
        for (const listener of roundTripListeners) {
          listener();
        }
      },
    };
    return microphone;
  };

  const closeMicrophone = (microphone: EngineMicrophone) => {
    if (microphone !== opened?.microphone) {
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
