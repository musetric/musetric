import {
  type Engine,
  type EngineState,
  hearLeadUnder,
  isRecording,
  judgeTakeLoudness,
} from '@musetric/engine';
import { engine } from '../../../../engine/engine.js';
import { type DoneWork, useProjectStore } from '../../store.js';
import { type Singer } from '../whileSinging/sungWord.js';
import { loudnessWords } from './takeWord.js';

const inaudibleDb = 1;

type HeardTake = NonNullable<EngineState['heardTake']>;

export type TakeCorrection = {
  projectId: number;
  take: Pick<HeardTake, 'takeId' | 'gainDb' | 'microphone'>;
  addedDb: number;
};

export type CorrectionStatus = Awaited<
  ReturnType<Engine['project']['changeTake']>
>['status'];

export type CorrectLoudness = (
  correction: TakeCorrection,
) => Promise<CorrectionStatus>;

const changeGain: CorrectLoudness = async (correction) => {
  const { projectId, take, addedDb } = correction;
  const { status } = await engine.project.changeTake(projectId, take.takeId, {
    gainDb: take.gainDb + addedDb,
  });
  return status;
};

const tellDone = (projectId: number, done: DoneWork) => {
  const { visitedProjectId, setDoneWork } = useProjectStore.getState();
  if (visitedProjectId === projectId && !isRecording(engine.store.get())) {
    setDoneWork(done);
  }
};

const moveMicrophone = (correction: TakeCorrection): boolean => {
  const { take, addedDb } = correction;
  const state = engine.store.get();
  if (state.voiceLevel !== take.microphone || isRecording(state)) {
    return false;
  }
  const { asideDb, gainDb } = state.voiceLevel;
  engine.voiceLevel.keepHeard({ heardDb: asideDb - addedDb, asideDb });
  const movedDb = engine.store.get().voiceLevel.gainDb - gainDb;
  return Math.abs(movedDb - addedDb) < inaudibleDb;
};

export const correctTake: CorrectLoudness = async (correction) => {
  const status = await changeGain(correction);
  if (status === 'changed') {
    tellDone(correction.projectId, 'takeAsLoud');
  }
  return status;
};

export const correctBoth: CorrectLoudness = async (correction) => {
  const status = await changeGain(correction);
  if (status === 'changed') {
    const moved = moveMicrophone(correction);
    tellDone(correction.projectId, moved ? 'bothAsLoud' : 'takeAsLoud');
  }
  return status;
};

const whenTakeHeard = async (): Promise<HeardTake | undefined> => {
  const { promise, resolve } = Promise.withResolvers<HeardTake | undefined>();
  const unwatchTake = engine.store.subscribe(
    (state) => state.heardTake,
    resolve,
  );
  const unwatchStart = engine.store.subscribe(isRecording, (recording) => {
    if (recording) {
      resolve(undefined);
    }
  });
  const take = await promise;
  unwatchTake();
  unwatchStart();
  return take;
};

const putRightWords: string[] = [...loudnessWords, 'uneven'];

export type EndingTake = {
  projectId: number;
  singer: Singer;
  correct: CorrectLoudness;
};

export const correctEndingTake = async (ending: EndingTake): Promise<void> => {
  const { projectId, singer, correct } = ending;
  const { quietTakeWords, setQuietTakeWords } = useProjectStore.getState();
  setQuietTakeWords([...quietTakeWords, ...putRightWords]);
  const take = await whenTakeHeard();
  if (!take) {
    return;
  }
  const { offset } = judgeTakeLoudness(
    hearLeadUnder(take.runs, singer.lead, singer.wantedDb),
  );
  if (!offset) {
    return;
  }
  const status = await correct({ projectId, take, addedDb: -offset.offsetDb });
  if (status === 'failed' && engine.store.get().heardTake === take) {
    const quiet = useProjectStore.getState().quietTakeWords;
    setQuietTakeWords(quiet.filter((word) => !putRightWords.includes(word)));
  }
};
