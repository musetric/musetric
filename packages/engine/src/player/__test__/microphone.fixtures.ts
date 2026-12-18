import {
  type EngineAudioSession,
  type EngineMicrophone,
  microphoneAccessDenied,
} from '../../audioSession/engineAudioSession.js';

const noop = (): void => undefined;

// eslint-disable-next-line @typescript-eslint/consistent-type-assertions
const fake = <Type>(value: object): Type => value as Type;

export type Microphone = {
  open: () => void;
  fail: (failure: Error) => void;
  closings: () => number;
};

export const createMicrophone = (): {
  session: EngineAudioSession;
} & Microphone => {
  let opened: (() => void) | undefined = undefined;
  let failed: ((failure: Error) => void) | undefined = undefined;
  let openedEarly = false;
  let closings = 0;
  const microphone: EngineMicrophone = {
    getSettings: () => ({}),
    getMeasuredInputLatency: () => 0,
    whenInputLatencyMeasured: async () => Promise.resolve(),
    createSource: () => fake<AudioNode>({ connect: noop, disconnect: noop }),
  };
  return {
    session: {
      openMicrophone: async () =>
        new Promise<EngineMicrophone>((resolve, reject) => {
          opened = () => {
            resolve(microphone);
            failed = undefined;
          };
          failed = reject;
          if (openedEarly) {
            openedEarly = false;
            opened();
          }
        }),
      closeMicrophone: () => {
        closings += 1;
      },
      enumerateDevices: async () => Promise.resolve([]),
      subscribeDevices: () => noop,
      readMicrophoneAccess: async () => Promise.resolve({ status: 'allowed' }),
      askMicrophoneAccess: async () => Promise.resolve({ status: 'allowed' }),
      subscribeMicrophoneAccess: () => noop,
      readMicrophoneRefusal: (error) =>
        error instanceof Error && error.message === microphoneAccessDenied
          ? 'app'
          : undefined,
      canOpenMicrophoneSettings: () => false,
      openMicrophoneSettings: noop,
    },
    open: () => {
      if (opened) {
        opened();
        opened = undefined;
      } else {
        openedEarly = true;
      }
    },
    fail: (failure) => {
      if (!failed) {
        throw new Error('No microphone is opening');
      }
      failed(failure);
      opened = undefined;
      failed = undefined;
    },
    closings: () => closings,
  };
};
