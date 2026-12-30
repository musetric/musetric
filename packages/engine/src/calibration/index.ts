import { type EngineOutputClock } from '../audioOutput/outputClock.js';
import { type OutputClockBasis } from '../audioOutput/outputClockBasis.js';
import { type EngineAudioSession } from '../audioSession/engineAudioSession.js';
import { type Store } from '../common/store.js';
import { type EngineStoreState } from '../ownState.js';
import { type EnginePlayer } from '../player/index.js';
import { tryWakeOutput } from '../player/outputWake.js';
import { type EngineKind } from '../protocol.cross.js';
import { type EngineRouteRuns } from '../route/index.js';
import { forgetBrokenCalibration, type RunOnRoute } from '../route/runs.js';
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
import { applyInputLatencyEstimate } from './estimate.js';
import { readUnsureGuess, watchMicrophone } from './failure.js';
import { clampRecordingLatencyFrameCount } from './limits.js';
import {
  type CalibrationMeasurementResult,
  measureRecordingLatency,
} from './measurement.js';
import { openRestingOutput, wakeCalibrationOutput } from './outputWake.js';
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

export type EngineCalibration = {
  setOutputLatencyMs: (latencyMs: number) => void;
  watchDelay: () => () => void;
  recheckDelay: () => Promise<void>;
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
  route: EngineRouteRuns;
  outputClock: EngineOutputClock;
  audioSession: EngineAudioSession;
  store: Store<EngineStoreState>;
  getPlayer: () => EnginePlayer;
};

export const createEngineCalibration = (
  options: CreateEngineCalibrationOptions,
): EngineCalibration => {
  const { audio, route, outputClock, audioSession, store } = options;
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
    wakeOutput: async (rechecked) =>
      engine === 'native'
        ? openRestingOutput(
            audioSession,
            store.get().microphoneDeviceId,
            rechecked,
          )
        : tryWakeOutput(outputClock),
  });
  route.onPairShown(correction.restore);

  const clickRound =
    audio &&
    createClickRound({
      store,
      audio,
      outputClock,
      sampleRate,
      begin: route.begin,
      stopSong: async () => stopActivePlayback(store, getPlayer()),
    });

  let preview: CalibrationPreview | undefined = undefined;
  const getPreview = (hearing: CalibrationAudio): CalibrationPreview => {
    preview ??= createCalibrationPreview({
      audio: hearing,
      sampleRate,
      outputClock,
      audioSession,
      store,
      refreshDevices: route.refresh,
      sendLatency,
    });
    return preview;
  };

  const measureOnRoute = async (
    run: CalibrationRun,
    onRoute: RunOnRoute,
  ): Promise<boolean> => {
    const isOver = () => run.isStopped() || onRoute.isStopped();
    await stopActivePlayback(store, getPlayer());
    const microphone = await Promise.race([
      preview?.whenOpened(),
      onRoute.whenStopped,
    ]);
    clickRound?.stop();
    if (!audio || !microphone || isOver()) {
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
      draft.calibrationTones = [];
      draft.calibrationError = undefined;
      draft.heardClick = draft.heardClick?.sure
        ? { ...draft.heardClick, recorded: false }
        : undefined;
    });
    const watch = watchMicrophone(microphone);
    const isOverAtLast = async () => run.isStopped() || onRoute.askStopped();

    const measure = async (): Promise<CalibrationMeasurementResult> => {
      const stop = Promise.race([onRoute.whenStopped, run.stopped, watch.lost]);
      const woken = await Promise.race([
        wakeCalibrationOutput(outputClock),
        stop.then(() => undefined),
      ]);
      if (woken === false) {
        return { kind: 'unanswered' };
      }
      await microphone.whenSettled?.();
      if (isOver()) {
        return { kind: 'stopped' };
      }
      return measureRecordingLatency({
        ...createClickListeners(store),
        audio,
        sampleRate,
        microphone,
        stop,
      });
    };

    try {
      const result = await measure();
      if (await isOverAtLast()) {
        return false;
      }
      const refusal = watch.nameRefusal(result);
      if (refusal || result.kind !== 'measured') {
        const guess = readUnsureGuess(result, refusal);
        if (guess !== undefined) {
          correction.hearUnsurely(guess);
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
      if (await isOverAtLast()) {
        return false;
      }
      console.error('Failed to calibrate recording latency', error);
      const failure = watch.nameFailure();
      store.update((draft) => {
        draft.calibrationError = failure;
      });
      return false;
    } finally {
      store.update((draft) => {
        draft.calibrating = false;
      });
    }
  };

  const runCalibration = async (run: CalibrationRun): Promise<boolean> => {
    const onRoute = route.begin('timing');
    try {
      return await measureOnRoute(run, onRoute);
    } finally {
      onRoute.end();
    }
  };

  return {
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
      store.update(forgetBrokenCalibration);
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
