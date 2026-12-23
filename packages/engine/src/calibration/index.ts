import {
  getRecordingLatencyDevicePairKey,
  resolveAudioInputDevice,
  resolveAudioOutputDevice,
} from '@musetric/audio/recording';
import { type EngineAudioOutput } from '../audioOutput/index.js';
import { type EngineOutputClock } from '../audioOutput/outputClock.js';
import { type OutputClockBasis } from '../audioOutput/outputClockBasis.js';
import { type EngineAudioSession } from '../audioSession/engineAudioSession.js';
import { type Store } from '../common/store.js';
import { type EngineStoreState } from '../ownState.js';
import { type EnginePlayer } from '../player/index.js';
import { type EngineKind } from '../protocol.cross.js';
import {
  type EngineOutputVolume,
  getRecordingLatencyFrameCount,
  isPlaying,
} from '../state.js';
import { type CalibrationAudio } from './audio.js';
import { createLatencyCorrection } from './correction.js';
import { createCalibrationDevices, type OutputChange } from './devices.js';
import { applyInputLatencyEstimate } from './estimate.js';
import { clampRecordingLatencyFrameCount } from './limits.js';
import { measureRecordingLatency } from './measurement.js';
import { createCalibrationMeter } from './meter.js';
import { watchCalibrationOutput } from './outputWatch.js';
import {
  type CalibrationPreview,
  createCalibrationPreview,
} from './preview.js';
import { recordingLatencyCalibrationClickCount } from './schedule.js';

const stopActivePlayback = async (
  store: Store<EngineStoreState>,
  player: EnginePlayer,
) => {
  if (isPlaying(store.get())) {
    await player.stop();
  }
};

const isTakeUnderWay = (state: EngineStoreState) =>
  (state.take === 'arming' || state.take === 'recording') &&
  state.session !== 'stopping';

const refuseTakeOutput = (store: Store<EngineStoreState>) => {
  if (isTakeUnderWay(store.get())) {
    store.update((draft) => {
      draft.takeRefusal = 'output';
    });
  }
};

const followOutputChange = async (
  store: Store<EngineStoreState>,
  player: EnginePlayer,
  change: OutputChange,
) => {
  if (change === 'takenOver' && !isTakeUnderWay(store.get())) {
    return;
  }
  refuseTakeOutput(store);
  await (change === 'gone'
    ? player.leaveOutput()
    : stopActivePlayback(store, player));
};

export type EngineCalibration = {
  selectInputDevice: (deviceId: string | undefined) => Promise<void>;
  selectOutputDevice: (deviceId: string | undefined) => Promise<void>;
  setManualLatencyMs: (latencyMs: number) => void;
  stopsAtBreak: (sinceMs: number) => Promise<boolean>;
  calibrate: () => Promise<boolean>;
  skip: () => void;
  subscribeOutputVolume: (
    listener: (volume: EngineOutputVolume) => void,
  ) => () => void;
  writeOutputVolume: (
    volume: number,
  ) => Promise<EngineOutputVolume | undefined>;
  openPreview: () => () => void;
};

export type CreateEngineCalibrationOptions = {
  engine: EngineKind;
  outputClockBasis?: OutputClockBasis;
  sampleRate: number;
  audio?: CalibrationAudio;
  audioOutput: EngineAudioOutput;
  outputClock: EngineOutputClock;
  audioSession: EngineAudioSession;
  store: Store<EngineStoreState>;
  getPlayer: () => EnginePlayer;
};

export const createEngineCalibration = (
  options: CreateEngineCalibrationOptions,
): EngineCalibration => {
  const { audio, audioOutput, outputClock, audioSession, store } = options;
  const { getPlayer } = options;
  const sendLatency = () => {
    getPlayer().sendLatency();
  };
  const { engine, outputClockBasis, sampleRate } = options;
  const correction = createLatencyCorrection({
    engine,
    outputClockBasis,
    sampleRate,
    store,
    sendLatency,
  });
  const { restore } = correction;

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
    onDevicePairShown: restore,
    onDeviceLost: restore,
    onActiveDeviceChanged: (devicePairKey, outputChange) => {
      if (outputChange === undefined) {
        void stopActivePlayback(store, getPlayer());
      } else if (!audioOutput.decidesOutputChanges) {
        void followOutputChange(store, getPlayer(), outputChange);
      }
      restore(devicePairKey);
    },
  });
  devices.start();

  let preview: CalibrationPreview | undefined = undefined;
  const getPreview = (hearing: CalibrationAudio): CalibrationPreview => {
    preview ??= createCalibrationPreview({
      audio: hearing,
      sampleRate,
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
    if (!audio || !microphone) {
      store.update((draft) => {
        if (draft.microphoneAccess.status === 'allowed') {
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
    const output = watchCalibrationOutput(store, devices, microphone);
    const lost = { told: false };
    const whenLost = microphone.whenLost?.().then(() => {
      lost.told = true;
    });

    try {
      await outputClock.wake();
      await outputClock.whenSettled();
      await microphone.whenSettled?.();

      const result = await measureRecordingLatency({
        audio,
        sampleRate,
        microphone,
        onLevel: meter.onLevel,
        onHeard: meter.onHeard,
        onClosed: meter.onClosed,
        stop: whenLost
          ? Promise.race([output.changed, whenLost])
          : output.changed,
      });
      store.update((draft) => {
        draft.calibrationClicks = result.verdicts;
      });

      const changed = await output.hasChanged();
      if (changed || lost.told || result.kind === 'stopped') {
        store.update((draft) => {
          draft.calibrationError =
            changed || !lost.told ? 'outputChanged' : 'calibration';
        });
        return false;
      }
      if (result.kind !== 'measured') {
        store.update((draft) => {
          draft.calibrationError =
            result.kind === 'lagGrew' ? 'outputLagGrew' : result.kind;
        });
        return false;
      }

      applyInputLatencyEstimate(store, {
        sampleRate,
        microphone,
        sendLatency,
      });
      correction.save(
        result.latencyFrameCount,
        'calibrated',
        result.roundTripFrameCount,
      );

      return true;
    } catch (error) {
      console.error('Failed to calibrate recording latency', error);
      const changed = await output.hasChanged();
      const lagGrew = output.lagGrew() && !lost.told;
      const failed = lagGrew ? 'outputLagGrew' : 'calibration';
      store.update((draft) => {
        draft.calibrationError = changed ? 'outputChanged' : failed;
      });
      return false;
    } finally {
      output.stop();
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
      await devices.refresh();
    },
    selectOutputDevice: async (deviceId) => {
      if (store.get().audioOutputDeviceId === deviceId) {
        return;
      }
      store.update((draft) => {
        draft.calibrationError = undefined;
      });
      await followOutputChange(store, getPlayer(), 'takenOver');
      try {
        await audioOutput.setDeviceId(deviceId);
        store.update((draft) => {
          draft.audioOutputDeviceId = deviceId;
        });
        restoreForCurrentDevices();
        devices.followChoice();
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
      correction.save(frameCount, 'manual');
    },
    stopsAtBreak: async (sinceMs) => {
      const change = await devices.readOutputBreak(sinceMs);
      const { take, session } = store.get();
      const songAlone = take === 'none' || session === 'stopping';
      if (change === 'gone') {
        refuseTakeOutput(store);
      }
      return change === 'gone' || (change === 'hidden' && songAlone);
    },
    calibrate: runCalibration,
    skip: () => {
      const { latencyDevicePairKey } = store.get();
      if (latencyDevicePairKey === undefined) {
        return;
      }
      store.update((draft) => {
        draft.calibrationSkippedPairKeys.push(latencyDevicePairKey);
      });
    },
    subscribeOutputVolume: (listener) =>
      audioSession.subscribeOutputVolume?.(listener) ?? (() => undefined),
    writeOutputVolume: async (volume) =>
      audioSession.writeOutputVolume?.(volume) ?? Promise.resolve(undefined),
    openPreview: () => (audio ? getPreview(audio).open() : () => undefined),
  };
};
