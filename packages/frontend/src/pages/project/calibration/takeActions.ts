import {
  type EngineState,
  getActiveRecording,
  getCalibrationNeeded,
  getMissingCalibration,
  isPlaying,
  isRecording,
  whenOutputChosen,
} from '@musetric/engine';
import { endpoints } from '../../../api/index.js';
import { queryClient } from '../../../api/queryClient.js';
import { engine } from '../../../engine/engine.js';
import { canStartPlayback } from '../buttons/playback.js';
import { getLoopTryPlan } from '../loop/loopTryPlan.js';
import {
  type CalibrationPrompt,
  getAskedTake,
  type TakeKind,
  useProjectStore,
} from '../store.js';
import { type TakeSong } from '../takeSong.js';
import { openVoiceCalibration } from '../voiceCalibration/openVoiceCalibration.js';
import { type Calibration } from './calibrationOrder.js';

const startTake = (kind: TakeKind, song: TakeSong) => {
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
  const { store, microphoneAccess, route } = engine;
  const current = store.get();
  const unasked = current.microphoneAccess.status === 'unasked';
  if (!unasked && !current.audioOutputChoice) {
    return microphoneAccess.use();
  }
  return waitUnlessCancelled(async (cancelled) => {
    const allowed = await Promise.race([microphoneAccess.use(), cancelled]);
    if (allowed && unasked) {
      await Promise.race([route.refresh(), cancelled]);
    }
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

const isRecordingChanging = (projectId: number): boolean =>
  queryClient.isMutating(endpoints.recording.changes(projectId)) > 0;

const waitForRecording = async (projectId: number): Promise<boolean> => {
  if (!isRecordingChanging(projectId)) {
    return true;
  }
  return waitUnlessCancelled(async (cancelled) => {
    const settled = Promise.withResolvers<void>();
    const mutations = queryClient.getMutationCache();
    const unwatch = mutations.subscribe(() => {
      if (!isRecordingChanging(projectId)) {
        settled.resolve();
      }
    });
    await Promise.race([settled.promise, cancelled]);
    unwatch();
    const changes = mutations.findAll(endpoints.recording.changes(projectId));
    return changes.at(-1)?.state.status === 'success';
  });
};

export const requestTake = async (kind: TakeKind, song: TakeSong) => {
  if (isRecordingChanging(song.projectId)) {
    void engine.player.wakeOutput();
  }
  if (
    !(await waitForTake()) ||
    !(await waitForTiming()) ||
    !(await waitForRecording(song.projectId))
  ) {
    return;
  }
  const missing = getMissingCalibration(engine.store.get());
  if (missing === 'voice') {
    openVoiceCalibration(kind, song);
  } else if (missing) {
    useProjectStore.getState().setCalibrationPrompt(kind);
  } else {
    startTake(kind, song);
  }
};

export const requestAskedTake = async (
  prompt: CalibrationPrompt | undefined,
  song: TakeSong,
) => {
  const kind = getAskedTake(prompt);
  if (kind) {
    await requestTake(kind, song);
  }
};

export const openOther = (
  calibration: Calibration,
  prompt: CalibrationPrompt,
  song: TakeSong,
) => {
  if (calibration === 'timing') {
    openVoiceCalibration(prompt, song, true);
    return;
  }
  const { setAudioSettingsOpen, setCalibrationPrompt } =
    useProjectStore.getState();
  setAudioSettingsOpen(false);
  setCalibrationPrompt(prompt, true);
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
