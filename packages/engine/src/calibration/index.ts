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
import { tryWakeOutput } from '../player/outputWake.js';
import { type EngineKind } from '../protocol.cross.js';
import {
  type EngineOutputVolume,
  getHeardLatencyFrameCount,
  getOutputLatencyFrameCount,
  isPlaying,
} from '../state.js';
import { type CalibrationAudio } from './audio.js';
import { createClickListeners } from './clickListeners.js';
import { createClickRound } from './clickRound.js';
import { createLatencyCorrection } from './correction.js';
import { watchDelay } from './delayWatch.js';
import { createCalibrationDevices, type OutputChange } from './devices.js';
import { applyInputLatencyEstimate } from './estimate.js';
import { nameFailure, nameRefusal } from './failure.js';
import { clampRecordingLatencyFrameCount } from './limits.js';
import {
  type CalibrationMeasurementResult,
  measureRecordingLatency,
} from './measurement.js';
import { createOutputChoice } from './outputChoice.js';
import { wakeCalibrationOutput } from './outputWake.js';
import { watchCalibrationOutput } from './outputWatch.js';
import {
  type CalibrationPreview,
  createCalibrationPreview,
} from './preview.js';
import { type CalibrationRun, createCalibrationRuns } from './runs.js';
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
  setOutputLatencyMs: (latencyMs: number) => void;
  watchDelay: () => () => void;
  recheckDelay: () => Promise<void>;
  refreshDevices: () => Promise<void>;
  stopsAtBreak: (sinceMs: number) => Promise<boolean>;
  calibrate: () => Promise<boolean>;
  stop: () => void;
  playClicks: (leadSeconds: number) => void;
  stopClicks: () => void;
  skip: () => void;
  forget: () => void;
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
    wakeOutput: async () => tryWakeOutput(outputClock),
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

  const clickRound =
    audio &&
    createClickRound({
      store,
      audio,
      outputClock,
      sampleRate,
      stopSong: async () => stopActivePlayback(store, getPlayer()),
    });

  const outputChoice = createOutputChoice({ store, audioOutput });

  const devices = createCalibrationDevices({
    store,
    audioOutput,
    audioSession,
    resetOutput: outputChoice.reset,
    onDevicePairShown: restore,
    onDeviceLost: restore,
    onActiveDeviceChanged: (devicePairKey, outputChange) => {
      clickRound?.stop();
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

  const runCalibration = async (run: CalibrationRun): Promise<boolean> => {
    await stopActivePlayback(store, getPlayer());
    const microphone = await preview?.whenOpened();
    clickRound?.stop();
    if (!audio || !microphone || run.isStopped()) {
      store.update((draft) => {
        draft.calibrationClicks = [];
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
      draft.calibrationHeard = [];
      draft.calibrationError = undefined;
      draft.heardClick = draft.heardClick?.sure
        ? { ...draft.heardClick, recorded: false }
        : undefined;
    });
    const output = watchCalibrationOutput(store, devices, microphone);
    const lost = { told: false };
    const whenLost = microphone.whenLost?.().then(() => {
      lost.told = true;
    });

    const measure = async (): Promise<CalibrationMeasurementResult> => {
      if (!(await wakeCalibrationOutput(outputClock))) {
        return { kind: 'unanswered' };
      }
      await microphone.whenSettled?.();
      if (run.isStopped()) {
        return { kind: 'stopped' };
      }
      return measureRecordingLatency({
        ...createClickListeners(store),
        audio,
        sampleRate,
        microphone,
        stop: Promise.race([
          output.changed,
          run.stopped,
          ...(whenLost ? [whenLost] : []),
        ]),
      });
    };

    try {
      const result = await measure();
      if (run.isStopped()) {
        return false;
      }
      const refusal = await nameRefusal(result, output, lost.told);
      if (refusal || result.kind !== 'measured') {
        if (
          refusal === result.kind &&
          'guessFrameCount' in result &&
          result.guessFrameCount !== undefined
        ) {
          correction.hearUnsurely(result.guessFrameCount);
        }
        store.update((draft) => {
          draft.calibrationError = refusal;
        });
        return false;
      }

      applyInputLatencyEstimate(store, {
        sampleRate,
        microphone,
        sendLatency,
      });
      correction.saveMeasured(
        result.latencyFrameCount,
        result.roundTripFrameCount,
      );

      return true;
    } catch (error) {
      if (run.isStopped()) {
        return false;
      }
      console.error('Failed to calibrate recording latency', error);
      const failure = await nameFailure(output, lost.told);
      store.update((draft) => {
        draft.calibrationError = failure;
      });
      return false;
    } finally {
      output.stop();
      store.update((draft) => {
        draft.calibrating = false;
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
    selectOutputDevice: async (deviceId) =>
      outputChoice.choose({
        deviceId,
        beforeSwitch: async () =>
          followOutputChange(store, getPlayer(), 'takenOver'),
        onSwitched: () => {
          clickRound?.stop();
          restoreForCurrentDevices();
          devices.followChoice();
        },
      }),
    setOutputLatencyMs: (latencyMs) => {
      const state = store.get();
      const heardAt = getHeardLatencyFrameCount(state);
      const backMs =
        heardAt !== undefined && Math.round((heardAt / sampleRate) * 1000);
      const frameCount =
        heardAt !== undefined && backMs === latencyMs
          ? heardAt
          : clampRecordingLatencyFrameCount(
              Math.round((latencyMs / 1000) * sampleRate),
              sampleRate,
            );
      if (frameCount === getOutputLatencyFrameCount(state)) {
        return;
      }
      store.update((draft) => {
        draft.delayByHand = preview?.isOpen() ?? false;
      });
      correction.saveOutputLatency(frameCount);
    },
    watchDelay: () => watchDelay(store),
    recheckDelay: correction.recheck,
    refreshDevices: async () => {
      await devices.refresh();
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
    ...createCalibrationRuns(runCalibration),
    playClicks: (leadSeconds) => {
      void clickRound?.play(leadSeconds);
    },
    stopClicks: () => {
      clickRound?.stop();
    },
    skip: () => {
      const { latencyDevicePairKey } = store.get();
      if (latencyDevicePairKey === undefined) {
        return;
      }
      store.update((draft) => {
        draft.calibrationSkippedPairKeys.push(latencyDevicePairKey);
      });
    },
    forget: correction.forget,
    subscribeOutputVolume: (listener) =>
      audioSession.subscribeOutputVolume?.(listener) ?? (() => undefined),
    writeOutputVolume: async (volume) =>
      audioSession.writeOutputVolume?.(volume) ?? Promise.resolve(undefined),
    openPreview: () => {
      const closePreview = audio ? getPreview(audio).open() : undefined;
      return () => {
        clickRound?.stop();
        closePreview?.();
        store.update((draft) => {
          draft.delayByHand = false;
          if (draft.heardClick) {
            draft.heardClick.recorded = false;
          }
        });
      };
    },
  };
};
