import { type api } from '@musetric/api';
import {
  type EngineRange,
  type EngineRangePlay,
  type EngineState,
  isLoopFixed,
  isRecording,
  isTryRunning,
  type PlaceWalk,
} from '@musetric/engine';
import { type QueryClient } from '@tanstack/react-query';
import { endpoints } from '../../../api/index.js';
import { engine } from '../../../engine/engine.js';
import { type PieceEdge } from '../piece/pieceModel.js';
import { type LoopNext, type LoopPress, useProjectStore } from '../store.js';
import { getLoopAtTime } from './loopRange.js';
import { getLoopBeside } from './loopSteps.js';
import { loopView } from './loopView.js';

export const isLoopAvailable = (state: EngineState): boolean =>
  Boolean(state.frameCount) &&
  !isRecording(state) &&
  state.statuses.realtime !== 'error';

const setLoop = (range: EngineRange) => {
  if (engine.store.get().range) {
    engine.player.setRange(range);
  } else {
    useProjectStore.getState().setLoopLeaving(undefined);
    engine.player.openLoop(range);
  }
};

export const previewLoop = (range: EngineRange, edge: PieceEdge) => {
  if (isLoopFixed(engine.store.get())) {
    return;
  }
  setLoop(range);
  loopView.lookAt(edge, edge === 'to' ? range.toFrame : range.fromFrame);
};

export const moveLoop = (range: EngineRange, play?: EngineRangePlay) => {
  if (isLoopFixed(engine.store.get())) {
    return;
  }
  setLoop(range);
  void engine.player.replayRange(play);
  loopView.comeHome();
};

const openPressedLoop = (
  press: LoopPress,
  subtitle: readonly api.subtitle.Segment[],
) => {
  const { loopPress, setLoopPress } = useProjectStore.getState();
  if (loopPress !== press) {
    return;
  }
  setLoopPress(undefined);
  const state = engine.store.get();
  if (!state.range && isLoopAvailable(state)) {
    const { sampleRate } = engine.opened;
    moveLoop(getLoopAtTime(subtitle, press.time, { ...state, sampleRate }));
  }
};

export type LoopSong = {
  projectId: number;
  queryClient: QueryClient;
};

export const enterLoop = (song: LoopSong) => {
  const { projectId, queryClient } = song;
  const press = { time: engine.position.read() / engine.opened.sampleRate };
  const { loopPress: waiting, setLoopPress } = useProjectStore.getState();
  setLoopPress(press);
  const lyrics = endpoints.subtitle.get(projectId);
  const read = queryClient.getQueryState(lyrics.queryKey);
  if (read && read.status !== 'pending') {
    openPressedLoop(press, read.data ?? []);
    return;
  }
  if (!waiting) {
    void engine.player.wakeOutput();
  }
  void queryClient
    .query({ ...lyrics, staleTime: 'static' })
    .catch(() => [])
    .then((subtitle) => {
      openPressedLoop(press, subtitle);
    });
};

const openLoopAt = (range: EngineRange, walk?: PlaceWalk) => {
  engine.player.openLoop(range, walk);
  void engine.player.replayRange();
  loopView.comeHome();
};

const goOn = (next: LoopNext | undefined) => {
  if (!next) {
    engine.player.closeLoop();
  } else if (next.kind === 'loop') {
    openLoopAt(next.range, next.walk);
  } else {
    engine.player.discardTries();
    if (next.kind !== 'stay') {
      next.go();
    }
  }
};

const getNext = (): LoopNext | undefined => {
  const { loopLeaving } = useProjectStore.getState();
  if (loopLeaving) {
    return loopLeaving.next;
  }
  return engine.store.get().placeWalk ? { kind: 'stay' } : undefined;
};

export const dropTries = () => {
  const next = getNext();
  useProjectStore.getState().setLoopLeaving(undefined);
  goOn(next);
};

const isKeepingTry = () =>
  useProjectStore.getState().loopLeaving?.phase === 'keeping';

export const leaveLoop = async (next?: LoopNext) => {
  const { range, loopTries, loopTryPhase } = engine.store.get();
  if (!range || isKeepingTry()) {
    return;
  }
  const { setLoopLeaving } = useProjectStore.getState();
  if (loopTries.length === 0) {
    setLoopLeaving(undefined);
    if (!next) {
      engine.player.closeLoop();
      return;
    }
    await engine.player.cancelTry();
    if (engine.store.get().range !== range) {
      return;
    }
    if (engine.store.get().loopTries.length === 0) {
      goOn(next);
      return;
    }
  } else if (loopTryPhase) {
    void engine.player.cancelTry();
  }
  setLoopLeaving({ phase: 'asked', next });
};

export const goToLoop = (range: EngineRange, walk?: PlaceWalk) => {
  if (engine.store.get().range) {
    void leaveLoop({ kind: 'loop', range, walk });
  } else {
    useProjectStore.getState().setLoopLeaving(undefined);
    openLoopAt(range, walk);
  }
};

const getStep = (
  subtitle: readonly api.subtitle.Segment[],
  state: EngineState,
  edge: PieceEdge,
): EngineRange | undefined =>
  state.range && state.loopTryPhase === undefined
    ? getLoopBeside(subtitle, state.range, edge, {
        ...state,
        sampleRate: engine.opened.sampleRate,
      })
    : undefined;

export const canStepLoop = (
  subtitle: readonly api.subtitle.Segment[],
  state: EngineState,
  edge: PieceEdge,
): boolean => getStep(subtitle, state, edge) !== undefined;

export const stepLoop = (
  subtitle: readonly api.subtitle.Segment[],
  edge: PieceEdge,
) => {
  const next = getStep(subtitle, engine.store.get(), edge);
  if (next) {
    void leaveLoop({ kind: 'loop', range: next });
  }
};

export const goToTime = (
  subtitle: readonly api.subtitle.Segment[],
  time: number,
) => {
  const state = engine.store.get();
  const { range } = state;
  const { sampleRate } = engine.opened;
  const frame = time * sampleRate;
  if (!range || (frame >= range.fromFrame && frame <= range.toFrame)) {
    return;
  }
  const next = getLoopAtTime(subtitle, time, { ...state, sampleRate });
  if (next.fromFrame !== range.fromFrame) {
    void leaveLoop({ kind: 'loop', range: next });
  }
};

export const chooseRecording = (go: () => void, name?: string) => {
  if (engine.store.get().loopTries.length === 0) {
    go();
  } else {
    void leaveLoop({ kind: 'recording', name, go });
  }
};

export const pickTry = async (number: number | undefined) => {
  const state = engine.store.get();
  if (isTryRunning(state) || isKeepingTry()) {
    return;
  }
  const picked = state.loopTries.find((item) => item.number === number);
  if (number !== undefined && !picked) {
    return;
  }
  engine.player.selectTry(picked?.id);
  if (picked?.id === state.loopSelectedTryId) {
    await engine.player.replayRange();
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
  const { loopSelectedTryId, loopTryPhase } = engine.store.get();
  if (loopSelectedTryId === undefined) {
    return;
  }
  const next = getNext();
  const { setLoopLeaving } = useProjectStore.getState();
  setLoopLeaving({ phase: 'keeping', next });
  if (loopTryPhase) {
    await engine.player.cancelTry();
  }
  if (await engine.player.insertTry(projectId, loopSelectedTryId)) {
    dropTries();
  } else {
    setLoopLeaving({ phase: 'failed', next });
  }
};
