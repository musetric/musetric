import { type api } from '@musetric/api';
import {
  type EngineRange,
  type EngineRangePlay,
  type EngineState,
  isLoopFixed,
  isRecording,
} from '@musetric/engine';
import { engine } from '../../../engine/engine.js';
import { useProjectStore } from '../store.js';
import { getLoopAtTime } from './loopRange.js';
import { hideLoopView, showLoopView } from './loopView.js';

export const isLoopAvailable = (state: EngineState): boolean =>
  Boolean(state.frameCount) &&
  !isRecording(state) &&
  state.statuses.realtime !== 'error';

export const previewLoop = (range: EngineRange) => {
  const state = engine.store.get();
  if (isLoopFixed(state)) {
    return;
  }
  if (state.range) {
    engine.player.setRange(range);
  } else {
    useProjectStore.getState().setLoopLeaving(undefined);
    engine.player.openLoop(range);
  }
  showLoopView(range);
};

export const moveLoop = (range: EngineRange, play?: EngineRangePlay) => {
  if (isLoopFixed(engine.store.get())) {
    return;
  }
  previewLoop(range);
  void engine.player.replayRange(play);
};

export const enterLoop = (subtitle: readonly api.subtitle.Segment[]) => {
  const state = engine.store.get();
  const { sampleRate } = engine.opened;
  moveLoop(
    getLoopAtTime(subtitle, engine.position.read() / sampleRate, {
      ...state,
      sampleRate,
    }),
  );
};

export const closeLoop = () => {
  useProjectStore.getState().setLoopLeaving(undefined);
  engine.player.closeLoop();
  hideLoopView();
};

const isKeepingTry = () => useProjectStore.getState().loopLeaving === 'keeping';

export const leaveLoop = () => {
  const { range, loopTries, loopTryPhase } = engine.store.get();
  if (!range || isKeepingTry()) {
    return;
  }
  if (loopTries.length === 0) {
    closeLoop();
    return;
  }
  if (loopTryPhase) {
    void engine.player.cancelTry();
  }
  useProjectStore.getState().setLoopLeaving('asked');
};

export const pickTry = (number: number | undefined) => {
  const { loopTries } = engine.store.get();
  if (isKeepingTry()) {
    return;
  }
  if (number === undefined) {
    engine.player.selectTry(undefined);
    return;
  }
  const picked = loopTries.find((item) => item.number === number);
  if (picked) {
    engine.player.selectTry(picked.id);
  }
};

export const deleteChosenTry = () => {
  const { loopTryPhase, loopSelectedTryId } = engine.store.get();
  if (
    loopTryPhase !== undefined ||
    loopSelectedTryId === undefined ||
    isKeepingTry()
  ) {
    return;
  }
  engine.player.deleteTry(loopSelectedTryId);
};

export const keepChosenTry = async (projectId: number) => {
  const { loopSelectedTryId } = engine.store.get();
  if (loopSelectedTryId === undefined) {
    return;
  }
  const { setLoopLeaving } = useProjectStore.getState();
  setLoopLeaving('keeping');
  if (await engine.player.insertTry(projectId, loopSelectedTryId)) {
    closeLoop();
  } else {
    setLoopLeaving('failed');
  }
};
