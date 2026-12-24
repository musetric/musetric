import { type api } from '@musetric/api';
import {
  type EngineState,
  getActiveRecording,
  getCalibrationNeeded,
  isPlaying,
  isRecording,
  whenOutputChosen,
} from '@musetric/engine';
import { engine } from '../../../engine/engine.js';
import { canStartPlayback } from '../buttons/playback.js';
import { getLoopTryPlan } from '../loop/loopTryPlan.js';
import { type CalibrationPrompt, useProjectStore } from '../store.js';

export type TakeKind = Exclude<CalibrationPrompt, 'settings' | 'take'>;

export type TakeSong = {
  projectId: number;
  subtitle: readonly api.subtitle.Segment[];
};

export const startTake = (kind: TakeKind, song: TakeSong) => {
  const { projectId, subtitle } = song;
  if (kind === 'record') {
    void engine.player.record(projectId);
    return;
  }
  const plan = getLoopTryPlan({
    ...engine.store.get(),
    subtitle,
    sampleRate: engine.opened.sampleRate,
  });
  if (plan) {
    void engine.player.recordTry(projectId, plan);
  }
};

type Wait = (cancelled: Promise<void>) => Promise<boolean>;

const waitUnlessCancelled = async (wait: Wait): Promise<boolean> => {
  const { store } = engine;
  const { setTakeWaiting } = useProjectStore.getState();
  const cancelled = Promise.withResolvers<void>();
  let kept = true;
  const cancel = () => {
    kept = false;
    cancelled.resolve();
  };
  setTakeWaiting(true);
  const watches = [
    useProjectStore.subscribe((state) => state.takeWaiting, cancel),
    store.subscribe(isPlaying, cancel),
    store.subscribe((state) => state.frameCount, cancel),
  ];
  const waited = await wait(cancelled.promise);
  for (const unwatch of watches) {
    unwatch();
  }
  setTakeWaiting(false);
  return waited && kept;
};

export const waitForTake = async (): Promise<boolean> => {
  const { store, microphoneAccess } = engine;
  const current = store.get();
  if (
    current.microphoneAccess.status !== 'unasked' &&
    !current.audioOutputChoice
  ) {
    return microphoneAccess.use();
  }
  return waitUnlessCancelled(async (cancelled) => {
    const allowed = await Promise.race([microphoneAccess.use(), cancelled]);
    if (allowed) {
      await whenOutputChosen(store, cancelled);
    }
    return allowed === true;
  });
};

const waitForTiming = async (): Promise<boolean> =>
  !getCalibrationNeeded(engine.store.get()) ||
  waitUnlessCancelled(async (cancelled) => {
    await Promise.race([engine.calibration.recheckDelay(), cancelled]);
    return true;
  });

export const requestTake = async (kind: TakeKind, song: TakeSong) => {
  if (!(await waitForTake()) || !(await waitForTiming())) {
    return;
  }
  if (getCalibrationNeeded(engine.store.get())) {
    useProjectStore.getState().setCalibrationPrompt(kind);
    return;
  }
  startTake(kind, song);
};

export const canPressRecord = (state: EngineState): boolean =>
  canStartPlayback(state) &&
  getActiveRecording(state) !== undefined &&
  (!state.realtimeDown ||
    isRecording(state) ||
    state.loopTryPhase !== undefined);

export const pressRecord = (song: TakeSong) => {
  const state = engine.store.get();
  if (!canPressRecord(state)) {
    return;
  }
  const { takeWaiting, setTakeWaiting } = useProjectStore.getState();
  if (takeWaiting) {
    setTakeWaiting(false);
    return;
  }
  if (state.range) {
    if (state.loopTryPhase) {
      void engine.player.takeBackTry();
      return;
    }
    void requestTake('recordTry', song);
    return;
  }
  if (isRecording(state)) {
    void engine.player.stopRecording();
    return;
  }
  void requestTake('record', song);
};
