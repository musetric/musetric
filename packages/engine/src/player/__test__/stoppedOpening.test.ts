import { expect, it } from 'vitest';
import { type EngineMicrophone } from '../../audioSession/engineAudioSession.js';
import { createEnginePosition } from '../position.js';
import { pressPlayback } from '../pressPlay.js';
import { createEngineStubPlayback } from '../stubPlayback.js';
import { createRecorderHarness } from './recorderHarness.js';
import { flush } from './seam.fixtures.js';

const openStage = () => {
  const openings: PromiseWithResolvers<EngineMicrophone>[] = [];
  const microphones: EngineMicrophone[] = [];
  const closed: EngineMicrophone[] = [];
  const { recorder, started } = createRecorderHarness(
    { play: async () => Promise.resolve(true), readPlaying: () => true },
    (microphone) => {
      microphones.push({ ...microphone }, { ...microphone });
      return {
        openMicrophone: async () => {
          const opening = Promise.withResolvers<EngineMicrophone>();
          openings.push(opening);
          return opening.promise;
        },
        closeMicrophone: (closing) => {
          closed.push(closing);
        },
      };
    },
  );
  return {
    recorder,
    started,
    closed,
    microphones,
    record: async (takeId: string) =>
      recorder.record({
        takeId,
        projectId: 1,
        startPlayback: pressPlayback(
          createEngineStubPlayback(createEnginePosition()),
        ),
      }),
    open: async (index: number) => {
      openings[index].resolve(microphones[index]);
      await flush();
    },
  };
};

it('gives a Record pressed after a Stop its own microphone while the stopped one still opens', async () => {
  const stage = openStage();
  const { recorder, closed, microphones } = stage;
  const [stopped, own] = microphones;
  const first = stage.record('first');
  await flush();
  recorder.cancel();
  await expect(first).resolves.toBe(false);
  const second = stage.record('second');
  await flush();
  await stage.open(0);
  expect(closed).toEqual([stopped]);
  expect(stage.started()).toBe(0);
  await stage.open(1);
  await expect(second).resolves.toBe(true);
  expect(recorder.isCurrentTake('second')).toBe(true);
  expect(closed).toEqual([stopped]);
  await recorder.stop();
  expect(closed).toEqual([stopped, own]);
});
