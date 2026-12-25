import {
  type AudioDevice,
  resolveAudioInputDevice,
} from '@musetric/audio/recording';
import { type EngineOutputClock } from '../audioOutput/outputClock.js';
import {
  refuseMicrophone,
  settleMicrophoneAccess,
} from '../audioSession/access.js';
import {
  type EngineAudioSession,
  type EngineMicrophone,
} from '../audioSession/engineAudioSession.js';
import { type Store } from '../common/store.js';
import { type EngineState } from '../state.js';
import { meterLevelOf } from '../voiceLevel/level.js';
import { type CalibrationAudio } from './audio.js';
import { applyInputLatencyEstimate } from './estimate.js';

const reopenTrialMs = 10_000;

export type CalibrationPreviewOptions = {
  audio: CalibrationAudio;
  sampleRate: number;
  outputClock: EngineOutputClock;
  audioSession: EngineAudioSession;
  store: Store<EngineState>;
  refreshDevices: () => Promise<AudioDevice[]>;
  sendLatency: () => void;
};

export type CalibrationPreview = {
  open: () => () => void;
  isOpen: () => boolean;
  whenOpened: () => Promise<EngineMicrophone | undefined>;
};

type Visit = {
  open?: () => Promise<void>;
  opening?: Promise<void>;
  closed: Promise<void>;
};

export const createCalibrationPreview = (
  options: CalibrationPreviewOptions,
): CalibrationPreview => {
  const { audio, sampleRate, outputClock, audioSession, store } = options;
  const { refreshDevices } = options;
  let activeMicrophone: EngineMicrophone | undefined = undefined;
  let visit: Visit | undefined = undefined;

  const settle = async (
    asked: Visit,
  ): Promise<EngineMicrophone | undefined> => {
    const { opening } = asked;
    await Promise.race([opening, asked.closed]);
    if (visit !== asked) {
      return undefined;
    }
    return asked.opening && asked.opening !== opening
      ? settle(asked)
      : activeMicrophone;
  };

  const whenOpened = async (): Promise<EngineMicrophone | undefined> => {
    if (!visit) {
      return undefined;
    }
    visit.opening ??= visit.open?.();
    return settle(visit);
  };

  const open = () => {
    const lifecycle = { cancelled: false, generation: 0 };
    const closed = Promise.withResolvers<void>();
    const own: Visit = { closed: closed.promise };
    let unwatchLevel: (() => void) | undefined = undefined;
    let unwatchRoundTrip: (() => void) | undefined = undefined;

    const stopWatching = () => {
      unwatchLevel?.();
      unwatchLevel = undefined;
      unwatchRoundTrip?.();
      unwatchRoundTrip = undefined;
    };

    const teardown = () => {
      stopWatching();
      if (activeMicrophone) {
        audioSession.closeMicrophone(activeMicrophone);
        activeMicrophone = undefined;
      }
      store.update((draft) => {
        draft.inputLevel = 0;
      });
    };

    const showLevel = (level: number) => {
      store.update((draft) => {
        draft.inputLevel = meterLevelOf(
          level,
          draft.voiceLevel.gainDb,
          draft.leadLoudnessDb,
        );
      });
    };

    const failInput = (error: unknown, generation: number) => {
      if (lifecycle.cancelled || generation !== lifecycle.generation) {
        return;
      }
      console.error('Failed to open microphone preview', error);
      own.opening = undefined;
      if (refuseMicrophone(store, audioSession, error)) {
        return;
      }
      store.update((draft) => {
        draft.calibrationError = 'preview';
      });
    };

    const openInput = async (afterLoss?: boolean) => {
      const current = ++lifecycle.generation;
      const isStale = (): boolean =>
        lifecycle.cancelled || current !== lifecycle.generation;
      stopWatching();
      if (activeMicrophone) {
        audioSession.closeMicrophone(activeMicrophone);
        activeMicrophone = undefined;
      }
      store.update((draft) => {
        draft.inputLevel = 0;
        draft.calibrationError = undefined;
      });

      try {
        await outputClock.wake();
        if (isStale()) {
          return;
        }

        const devices = await refreshDevices();
        if (isStale()) {
          return;
        }
        const inputDevice = resolveAudioInputDevice(devices, {
          explicitDeviceId: store.get().microphoneDeviceId,
        });
        const microphone = await audioSession.openMicrophone({
          deviceId: inputDevice?.deviceId,
        });
        if (isStale()) {
          audioSession.closeMicrophone(microphone);
          return;
        }
        activeMicrophone = microphone;
        settleMicrophoneAccess(store, { status: 'allowed' });

        const refreshedDevices = await refreshDevices();
        if (isStale() || activeMicrophone !== microphone) {
          return;
        }
        const expectedInputDevice = resolveAudioInputDevice(refreshedDevices, {
          explicitDeviceId: store.get().microphoneDeviceId,
        });
        const currentDeviceId = microphone.getSettings().deviceId;
        let previewMicrophone = microphone;
        if (
          expectedInputDevice &&
          currentDeviceId &&
          expectedInputDevice.deviceId !== currentDeviceId
        ) {
          audioSession.closeMicrophone(microphone);
          activeMicrophone = undefined;
          previewMicrophone = await audioSession.openMicrophone({
            deviceId: expectedInputDevice.deviceId,
          });
          if (isStale()) {
            audioSession.closeMicrophone(previewMicrophone);
            return;
          }
          activeMicrophone = previewMicrophone;
        }

        const estimate = () => {
          applyInputLatencyEstimate(store, {
            sampleRate,
            microphone: previewMicrophone,
            sendLatency: options.sendLatency,
          });
        };
        estimate();
        void previewMicrophone.whenInputLatencyMeasured().then(() => {
          if (!isStale()) {
            estimate();
          }
        });

        unwatchRoundTrip = previewMicrophone.subscribeRoundTrip?.(estimate);
        unwatchLevel = audio.watchLevel(previewMicrophone, showLevel);
        const openedAt = performance.now();
        void previewMicrophone.whenLost?.().then((reason) => {
          if (isStale()) {
            return;
          }
          console.error(
            'The engine lost the microphone of the preview',
            reason,
          );
          if (!afterLoss || performance.now() - openedAt >= reopenTrialMs) {
            own.opening = openInput(true);
            return;
          }
          teardown();
          failInput(
            new Error(`The microphone opened again is lost: ${reason}`),
            current,
          );
        });
      } catch (error) {
        failInput(error, current);
      }
    };

    const trackedInputDeviceId = (state: EngineState) =>
      state.microphoneDeviceId;
    const trackedOutputDeviceId = (state: EngineState) =>
      state.audioOutputDeviceId;

    const unsubscribeInput = store.subscribe(trackedInputDeviceId, () => {
      own.opening = openInput();
    });
    const unsubscribeOutput = store.subscribe(trackedOutputDeviceId, () => {
      own.opening = openInput();
    });

    own.open = openInput;
    own.opening = own.open();
    visit = own;

    return () => {
      lifecycle.cancelled = true;
      if (visit === own) {
        visit = undefined;
      }
      closed.resolve();
      unsubscribeInput();
      unsubscribeOutput();
      teardown();
    };
  };

  return {
    open,
    isOpen: () => visit !== undefined,
    whenOpened,
  };
};
