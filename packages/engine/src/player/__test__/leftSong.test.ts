import { describe, expect, it, onTestFinished } from 'vitest';
import { isPlaying } from '../../state.js';
import { createEnginePosition } from '../position.js';
import { pressPlayback } from '../pressPlay.js';
import { createEngineStubPlayback } from '../stubPlayback.js';
import { rate, tryPlan } from './player.fixtures.js';
import { createRecorderHarness } from './recorderHarness.js';
import { createSeam, flush, type Seam } from './seam.fixtures.js';

const quantaOfSeconds = (seconds: number) => Math.round((seconds * rate) / 128);

const open = async () => {
  const seam = await createSeam();
  onTestFinished(() => {
    seam.close();
  });
  return seam;
};

const expectNothingBegan = (seam: Seam) => {
  const state = seam.store.get();
  expect(seam.host).toEqual([]);
  expect(state.take).toBe('none');
  expect(state.session).toBe('idle');
  expect(state.takeRefusal).toBeUndefined();
  expect(state.range).toBeUndefined();
  expect(state.loopTryPhase).toBeUndefined();
  expect(isPlaying(state)).toBe(false);
};

describe('a song left before its take begins', () => {
  it.each([
    ['a take', async (seam: Seam) => seam.player.record(1)],
    [
      'a try of a loop',
      async (seam: Seam) => {
        seam.player.openLoop({ fromFrame: rate, toFrame: 3 * rate });
        await seam.player.recordTry(1, tryPlan);
      },
    ],
  ])('takes back %s whose microphone opens later', async (_name, record) => {
    const seam = await open();
    const recording = record(seam);
    await flush();
    expect(seam.store.get().take).toBe('arming');
    const leaving = seam.player.leaveSong();
    seam.microphone.open();
    await seam.run(quantaOfSeconds(0.5));
    await recording;
    await leaving;
    expectNothingBegan(seam);
  });

  it('takes back a take that waits for a Stop before it', async () => {
    const seam = await open();
    const stopping = seam.player.stop();
    const recording = seam.player.record(1);
    const leaving = seam.player.leaveSong();
    seam.microphone.open();
    await seam.run(quantaOfSeconds(0.5));
    await Promise.all([stopping, recording, leaving]);
    expectNothingBegan(seam);
  });

  it('says nothing of a take cancelled while the song was to begin', async () => {
    const played = Promise.withResolvers<boolean>();
    const { recorder, started, store } = createRecorderHarness({
      play: async () => played.promise,
    });
    const recording = recorder.record({
      takeId: 'take',
      projectId: 1,
      startPlayback: pressPlayback(
        createEngineStubPlayback(createEnginePosition()),
      ),
    });
    await flush();
    expect(started()).toBe(1);
    recorder.cancel();
    played.resolve(true);
    await recording;
    expect(store.get().takeRefusal).toBeUndefined();
  });
});
