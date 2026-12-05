import {
  type AudioDevice,
  getRecordingLatencyDevicePairKey,
  resolveAudioInputDevice,
  resolveAudioOutputDevice,
} from '@musetric/audio/recording';
import { type EngineAudioOutput } from '../audioOutput/index.js';
import { type EngineOutputClock } from '../audioOutput/outputClock.js';
import { type EngineAudioSession } from '../audioSession/engineAudioSession.js';
import { type Store } from '../common/store.js';
import { type EngineStoreState } from '../ownState.js';
import { type EnginePlayer } from '../player/index.js';
import { type EngineKind } from '../protocol.cross.js';
import {
  type EngineOutputVolume,
  type EngineState,
  getInputLatencyFrameCount,
  getOutputLatencyFrameCount,
  getRecordingLatencyFrameCount,
  isPlaying,
} from '../state.js';
import { createCalibrationDevices } from './devices.js';
import { applyInputLatencyEstimate } from './estimate.js';
import { clampRecordingLatencyFrameCount } from './limits.js';
import { measureRecordingLatency } from './measurement.js';
import { createCalibrationMeter } from './meter.js';
import microphoneCalibrationWorkletUrl from './microphone.worklet.ts?worker&url';
import {
  type CalibrationPreview,
  createCalibrationPreview,
} from './preview.js';
import { microphoneCalibrationProcessorName } from './protocol.cross.js';
import { recordingLatencyCalibrationClickCount } from './schedule.js';
import {
  type CalibrationLatencyStore,
  createCalibrationLatencyStore,
} from './storage.js';

const routeToleranceSeconds = 0.03;

const isSameRoute = (
  state: EngineState,
  outputLatencyFrameCount: number,
  sampleRate: number,
) =>
  Math.abs(state.outputLatencyFrameCount - outputLatencyFrameCount) <=
  routeToleranceSeconds * sampleRate;

const clearCorrection = (state: EngineStoreState) => {
  state.latencyCorrectionFrameCount = 0;
  state.outputCorrectionFrameCount = undefined;
  state.correctedOutputLatencyFrameCount = undefined;
  state.latencySource = 'estimated';
};

const restoreLatencyState = (
  store: Store<EngineStoreState>,
  latencyStore: CalibrationLatencyStore,
  devicePairKey: string,
) => {
  const stored = latencyStore.find(
    devicePairKey,
    store.get().outputLatencyFrameCount,
  );
  store.update((state) => {
    state.latencyDevicePairKey = devicePairKey;
    if (stored) {
      state.latencyCorrectionFrameCount = stored.latencyCorrectionFrameCount;
      state.outputCorrectionFrameCount = stored.outputCorrectionFrameCount;
      state.correctedOutputLatencyFrameCount = stored.outputLatencyFrameCount;
      state.latencySource = stored.source;
    } else {
      clearCorrection(state);
    }
  });
};

const hasHiddenInputs = (devices: AudioDevice[]) =>
  devices.some(
    (device) => device.kind === 'audioinput' && device.deviceId === '',
  );

const stopActivePlayback = async (
  store: Store<EngineStoreState>,
  player: EnginePlayer,
) => {
  if (isPlaying(store.get())) {
    await player.stop();
  }
};

export type EngineCalibration = {
  selectInputDevice: (deviceId: string | undefined) => Promise<void>;
  selectOutputDevice: (deviceId: string | undefined) => Promise<void>;
  setManualLatencyMs: (latencyMs: number) => void;
  calibrate: () => Promise<boolean>;
  skip: () => void;
  readOutputVolume: () => Promise<EngineOutputVolume | undefined>;
  writeOutputVolume: (
    volume: number,
  ) => Promise<EngineOutputVolume | undefined>;
  openPreview: () => () => void;
};

export type CreateEngineCalibrationOptions = {
  engine: EngineKind;
  sampleRate: number;
  getContext: () => AudioContext;
  audioOutput: EngineAudioOutput;
  outputClock: EngineOutputClock;
  audioSession: EngineAudioSession;
  store: Store<EngineStoreState>;
  getPlayer: () => EnginePlayer;
};

export const createEngineCalibration = (
  options: CreateEngineCalibrationOptions,
): EngineCalibration => {
  const { getContext, audioOutput, outputClock, audioSession, store } = options;
  const { getPlayer } = options;
  const sendLatency = () => {
    getPlayer().sendLatency();
  };
  const { engine, sampleRate } = options;
  const latencyStore = createCalibrationLatencyStore(
    Math.round(routeToleranceSeconds * sampleRate),
    engine,
  );

  const restore = (devicePairKey: string) => {
    const lastDevicePairKey = hasHiddenInputs(store.get().audioDevices)
      ? latencyStore.getLastDevicePairKey()
      : undefined;
    restoreLatencyState(
      store,
      latencyStore,
      lastDevicePairKey ?? devicePairKey,
    );
    sendLatency();
  };

  const saveCorrection = (
    targetLatencyFrameCount: number,
    source: 'manual' | 'calibrated',
    correctsOutput: boolean,
  ) => {
    const state = store.get();
    const inputLatencyFrameCount = getInputLatencyFrameCount(state);
    const outputCorrectionFrameCount = correctsOutput
      ? targetLatencyFrameCount -
        inputLatencyFrameCount -
        state.outputLatencyFrameCount
      : state.outputCorrectionFrameCount;
    const latencyCorrectionFrameCount = correctsOutput
      ? 0
      : targetLatencyFrameCount -
        inputLatencyFrameCount -
        getOutputLatencyFrameCount(state);
    store.update((draft) => {
      draft.latencyCorrectionFrameCount = latencyCorrectionFrameCount;
      draft.outputCorrectionFrameCount = outputCorrectionFrameCount;
      draft.correctedOutputLatencyFrameCount = draft.outputLatencyFrameCount;
      draft.latencySource = source;
    });
    sendLatency();
    if (state.latencyDevicePairKey !== undefined) {
      latencyStore.set(state.latencyDevicePairKey, {
        outputLatencyFrameCount: state.outputLatencyFrameCount,
        latencyCorrectionFrameCount,
        outputCorrectionFrameCount,
        source,
      });
    }
  };

  store.subscribe(
    (state) => state.latencyDevicePairKey,
    (devicePairKey) => {
      if (devicePairKey !== undefined) {
        restore(devicePairKey);
      }
    },
  );
  store.subscribe(
    (state) => state.outputLatencyFrameCount,
    () => {
      const state = store.get();
      const corrected = state.correctedOutputLatencyFrameCount;
      if (corrected === undefined) {
        if (state.latencyDevicePairKey !== undefined) {
          restore(state.latencyDevicePairKey);
        }
        return;
      }
      if (!isSameRoute(state, corrected, sampleRate)) {
        store.update(clearCorrection);
        sendLatency();
      }
    },
  );

  const restoreForCurrentDevices = () => {
    const state = store.get();
    const inputDevice = resolveAudioInputDevice(state.audioDevices, {
      explicitDeviceId: state.microphoneDeviceId,
    });
    const outputDevice = resolveAudioOutputDevice(state.audioDevices, {
      explicitDeviceId: state.audioOutputDeviceId,
    });
    restore(getRecordingLatencyDevicePairKey(inputDevice, outputDevice));
  };

  const devices = createCalibrationDevices({
    store,
    audioOutput,
    audioSession,
    onInitialDevicePair: restore,
    onDeviceLost: restore,
    onActiveDeviceChanged: (devicePairKey) => {
      void stopActivePlayback(store, getPlayer());
      restore(devicePairKey);
    },
  });
  devices.start();

  let preview: CalibrationPreview | undefined = undefined;
  const getPreview = (): CalibrationPreview => {
    preview ??= createCalibrationPreview({
      getContext,
      outputClock,
      audioSession,
      store,
      refreshDevices: async () => devices.refresh(),
      sendLatency,
    });
    return preview;
  };

  const runCalibration = async (): Promise<boolean> => {
    const microphone = preview?.getMicrophone();
    if (!microphone) {
      store.update((draft) => {
        if (draft.microphoneDenial) {
          draft.microphoneDenialOpen = true;
        } else {
          draft.calibrationError = 'calibration';
        }
      });
      return false;
    }

    store.update((draft) => {
      draft.calibrating = true;
      draft.calibrationClicks = Array.from(
        { length: recordingLatencyCalibrationClickCount },
        () => 'pending',
      );
      draft.calibrationClickIndex = -1;
      draft.calibrationLevel = 0;
      draft.calibrationError = undefined;
    });
    const meter = createCalibrationMeter(store);

    try {
      await outputClock.wake();
      await outputClock.whenSettled();

      const inputDevice = resolveAudioInputDevice(store.get().audioDevices, {
        explicitDeviceId: store.get().microphoneDeviceId,
      });
      const result = await measureRecordingLatency({
        context: getContext(),
        audioSession,
        outputNode: audioOutput.getOutputNode(),
        playOutput: audioOutput.play,
        workletUrl: microphoneCalibrationWorkletUrl,
        processorName: microphoneCalibrationProcessorName,
        deviceId: inputDevice?.deviceId,
        microphone,
        onLevel: meter.onLevel,
        onHeard: meter.onHeard,
        onClosed: meter.onClosed,
      });
      store.update((draft) => {
        draft.calibrationClicks = result.verdicts;
      });

      if (result.kind !== 'measured') {
        store.update((draft) => {
          draft.calibrationError = result.kind;
        });
        return false;
      }

      applyInputLatencyEstimate(store, {
        sampleRate: getContext().sampleRate,
        microphone,
        sendLatency,
      });
      saveCorrection(
        result.latencyFrameCount,
        'calibrated',
        microphone.exactRoundTripLatency !== undefined,
      );

      return true;
    } catch (error) {
      console.error('Failed to calibrate recording latency', error);
      store.update((draft) => {
        draft.calibrationError = 'calibration';
      });
      return false;
    } finally {
      meter.stop();
      store.update((draft) => {
        draft.calibrating = false;
        draft.calibrationLevel = 0;
      });
    }
  };

  return {
    selectInputDevice: async (deviceId) => {
      if (store.get().microphoneDeviceId === deviceId) {
        return;
      }
      store.update((draft) => {
        draft.calibrationError = undefined;
      });
      await stopActivePlayback(store, getPlayer());
      store.update((draft) => {
        draft.microphoneDeviceId = deviceId;
      });
      restoreForCurrentDevices();
    },
    selectOutputDevice: async (deviceId) => {
      if (store.get().audioOutputDeviceId === deviceId) {
        return;
      }
      store.update((draft) => {
        draft.calibrationError = undefined;
      });
      await stopActivePlayback(store, getPlayer());
      try {
        await audioOutput.setDeviceId(deviceId);
        store.update((draft) => {
          draft.audioOutputDeviceId = deviceId;
        });
        restoreForCurrentDevices();
      } catch (error) {
        console.error('Failed to select audio output', error);
        store.update((draft) => {
          draft.calibrationError = 'output';
        });
      }
    },
    setManualLatencyMs: (latencyMs) => {
      const frameCount = clampRecordingLatencyFrameCount(
        Math.round((latencyMs / 1000) * sampleRate),
        sampleRate,
      );
      if (frameCount === getRecordingLatencyFrameCount(store.get())) {
        return;
      }
      saveCorrection(frameCount, 'manual', false);
    },
    calibrate:
      engine === 'native'
        ? async () => {
            console.error(
              'The native engine calibrates once it records through its own input',
            );
            return Promise.resolve(false);
          }
        : runCalibration,
    skip: () => {
      const { latencyDevicePairKey } = store.get();
      if (latencyDevicePairKey === undefined) {
        return;
      }
      store.update((draft) => {
        draft.calibrationSkippedPairKeys.push(latencyDevicePairKey);
      });
    },
    readOutputVolume: async () =>
      audioSession.readOutputVolume?.() ?? Promise.resolve(undefined),
    writeOutputVolume: async (volume) =>
      audioSession.writeOutputVolume?.(volume) ?? Promise.resolve(undefined),
    openPreview: () =>
      engine === 'native' ? () => undefined : getPreview().open(),
  };
};
