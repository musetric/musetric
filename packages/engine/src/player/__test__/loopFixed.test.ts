import { expect, it, onTestFinished } from 'vitest';
import { createStore } from '../../common/store.js';
import { type EngineStoreState, initialEngineState } from '../../ownState.js';
import { type EngineProject } from '../../project/index.js';
import { settleLoopTry } from '../loopTry.js';
import { rate, tryPlan } from './player.fixtures.js';
import { createSeam, flush } from './seam.fixtures.js';

const line = { fromFrame: rate, toFrame: 3 * rate };
const nextLine = { fromFrame: 4 * rate, toFrame: 6 * rate };
const sung = { id: 'sung', startFrame: rate, frameCount: 2 * rate };

const open = async () => {
  const seam = await createSeam();
  onTestFinished(() => {
    seam.close();
  });
  seam.player.openLoop(line);
  return {
    ...seam,
    runSeconds: async (seconds: number) =>
      seam.run(Math.round((seconds * rate) / 128)),
    moveTo: (range: typeof line) => {
      seam.player.setRange(range);
      return seam.store.get().range;
    },
  };
};

it('moves the range of a loop until a try begins, and again once it is cancelled', async () => {
  const seam = await open();
  expect(seam.moveTo(nextLine)).toEqual(nextLine);
  expect(seam.moveTo(line)).toEqual(line);
  const recording = seam.player.recordTry(1, tryPlan);
  await flush();
  expect(seam.moveTo(nextLine)).toEqual(line);
  seam.microphone.open();
  await seam.runSeconds(0.5);
  await recording;
  expect(seam.moveTo(nextLine)).toEqual(line);
  const cancelling = seam.player.cancelTry();
  await seam.runSeconds(0.5);
  await cancelling;
  expect(seam.host).toContain('try.drop');
  expect(seam.moveTo(nextLine)).toEqual(nextLine);
});

it('holds the range for as long as the loop has a try', async () => {
  const seam = await open();
  seam.store.update((state) => {
    state.loopTries = [{ ...sung, number: 1, tempoRatio: 1 }];
  });
  expect(seam.moveTo(nextLine)).toEqual(line);
  seam.player.discardTries();
  expect(seam.moveTo(nextLine)).toEqual(nextLine);
});

it('cuts the range of a try while the song is aside', async () => {
  const seam = await open();
  await seam.player.setAside();
  seam.player.setRange(line);
  seam.store.update((state) => {
    state.loopTries = [{ ...sung, number: 1, tempoRatio: 1 }];
  });
  const cut = { ...line, toFrame: 2 * rate };
  expect(seam.moveTo(cut)).toEqual(cut);
  seam.store.update((state) => {
    state.loopTryPhase = 'writing';
  });
  expect(seam.moveTo(line)).toEqual(cut);
});

it.each([
  ['keeps a try that ends in its loop', line, [sung.id]],
  ['drops a try whose loop closed while it ended', undefined, []],
])('%s', async (_name, range, kept) => {
  const store = createStore<EngineStoreState>(initialEngineState);
  store.update((state) => {
    state.range = line;
    state.loopTryPhase = 'writing';
  });
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
  const project = {
    settleLoopTry: async () => {
      store.update((state) => {
        state.range = range;
      });
      return Promise.resolve(sung);
    },
    selectLoopTry: () => undefined,
  } as Partial<EngineProject> as EngineProject;
  await settleLoopTry({
    store,
    project,
    settled: true,
    keep: true,
    tempoRatio: 1,
  });
  expect(store.get().loopTries.map((item) => item.id)).toEqual(kept);
  expect(store.get().loopTryPhase).toBeUndefined();
});
