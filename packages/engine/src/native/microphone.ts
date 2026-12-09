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
  lose: (reason: string) => void;
};

type Told = { roundTripLatency?: number; lostReason?: string };

export const createNativeEngineAudioSession = (
  system: EngineAudioSession,
  bridge: NativeBridge,
  sampleRate: number,
  onTapped?: CapturedChunkListener,
): EngineAudioSession => {
  let opened: OpenedMicrophone | undefined = undefined;
  const unanswered = new Map<number, Told>();
  bridge.listen((event) => {
    if (event.type === 'roundTrip') {
      const roundTripLatency = event.latencyFrames / sampleRate;
      if (opened?.number === event.microphone) {
        opened.move(roundTripLatency);
      } else {
        const told = unanswered.get(event.microphone);
        unanswered.set(event.microphone, { ...told, roundTripLatency });
      }
    } else if (event.type === 'microphoneLost') {
      if (opened?.number === event.microphone) {
        const { lose } = opened;
        opened = undefined;
        lose(event.reason);
      } else {
        const told = unanswered.get(event.microphone);
        unanswered.set(event.microphone, { ...told, lostReason: event.reason });
      }
    }
  });

  const openInTurn = async (request: EngineMicrophoneRequest) => {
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
    const told = unanswered.get(input.microphone) ?? {};
    unanswered.clear();
    const deviceId = ids ? ids.toPage(input.deviceId) : input.deviceId;
    const roundTripListeners = new Set<() => void>();
    const lost = Promise.withResolvers<string>();
    const microphone: EngineMicrophone = {
      getSettings: () => ({ deviceId }),
      getMeasuredInputLatency: () => undefined,
      whenInputLatencyMeasured: async () => Promise.resolve(),
      exactRoundTripLatency:
        told.roundTripLatency ?? input.latencyFrames / sampleRate,
      subscribeRoundTrip: (listener) => {
        roundTripListeners.add(listener);
        return () => {
          roundTripListeners.delete(listener);
        };
      },
      whenLost: async () => lost.promise,
      createSource: () => {
        throw new Error('The native engine hears its microphone itself');
      },
    };
    if (told.lostReason !== undefined) {
      lost.resolve(told.lostReason);
      return microphone;
    }
    opened = {
      number: input.microphone,
      microphone,
      move: (roundTripLatency) => {
        microphone.exactRoundTripLatency = roundTripLatency;
        for (const listener of roundTripListeners) {
          listener();
        }
      },
      lose: lost.resolve,
    };
    return microphone;
  };

  let opening: Promise<unknown> = Promise.resolve();
  const openMicrophone = async (request: EngineMicrophoneRequest) => {
    const turn = opening.then(async () => openInTurn(request));
    opening = turn.catch(() => undefined);
    return turn;
  };

  const closeMicrophone = (microphone: EngineMicrophone) => {
    if (microphone !== opened?.microphone) {
      return;
    }
    const { number } = opened;
    opened = undefined;
    bridge.closeMicrophone(number).catch((error: unknown) => {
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
