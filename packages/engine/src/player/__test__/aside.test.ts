import { expect, it, onTestFinished } from 'vitest';
import { rate } from './player.fixtures.js';
import { createSeam, type CreateSeamOptions, flush } from './seam.fixtures.js';

const line = { fromFrame: rate, toFrame: 3 * rate };
const piece = { fromFrame: 4 * rate, toFrame: 6 * rate };

const sung = (id: string, number: number) => ({
  id,
  number,
  startFrame: line.fromFrame,
  frameCount: 2 * rate,
  tempoRatio: 1,
});

const open = async (options?: CreateSeamOptions) => {
  const seam = await createSeam(options);
  onTestFinished(() => {
    seam.close();
  });
  return seam;
};

it('leaves the loop, its tries, the mixer and the place as they were', async () => {
  const seam = await open();
  const { player, store, position } = seam;
  player.openLoop(line);
  store.update((state) => {
    state.loopTries = [sung('first', 1), sung('second', 2)];
    state.loopSelectedTryId = 'first';
  });
  player.setTrackVolume('lead', 0.2);
  player.setTrackVolume('recording', 1.5);
  player.setMetronomeEnabled(true);
  player.seek(2 * rate, 'subtitle');
  const before = store.get();

  const putBack = await player.setAside();
  expect(store.get()).toMatchObject({
    loopTries: [],
    trackVolumes: { lead: 1, backing: 1, instrumental: 1, recording: 1 },
    metronomeEnabled: false,
  });
  expect(store.get().range).toBeUndefined();
  expect(store.get().loopSelectedTryId).toBeUndefined();

  player.setRange(piece);
  store.update((state) => {
    state.loopTries = [sung('piece', 1)];
    state.loopSelectedTryId = 'piece';
  });
  player.setTrackVolume('instrumental', 0);
  expect(position.read()).toBe(piece.fromFrame);

  await putBack();
  const { range, loopTries, loopSelectedTryId } = store.get();
  const { trackVolumes, metronomeEnabled } = store.get();
  expect({
    range,
    loopTries,
    loopSelectedTryId,
    trackVolumes,
    metronomeEnabled,
  }).toEqual({
    range: before.range,
    loopTries: before.loopTries,
    loopSelectedTryId: before.loopSelectedTryId,
    trackVolumes: before.trackVolumes,
    metronomeEnabled: before.metronomeEnabled,
  });
  expect(position.read()).toBe(2 * rate);
  expect(seam.host).toEqual(['try.delete piece']);
});

it('brings only the mixer back when the song is left meanwhile', async () => {
  const { player, store, position } = await open();
  player.openLoop(line);
  store.update((state) => {
    state.loopTries = [sung('first', 1)];
  });
  player.setTrackVolume('lead', 0.2);
  const putBack = await player.setAside();
  store.update((state) => {
    state.songAside = undefined;
  });
  player.seek(5 * rate, 'subtitle');

  await putBack();
  expect(store.get().range).toBeUndefined();
  expect(store.get().loopTries).toEqual([]);
  expect(position.read()).toBe(5 * rate);
  expect(store.get().trackVolumes.lead).toBeCloseTo(0.2);
});

it('waits until what was put aside before is back', async () => {
  const { player, store } = await open();
  player.setTrackVolume('lead', 0.2);
  const putBack = await player.setAside();
  let second = false;
  const settingAside = player.setAside().then((putBackAgain) => {
    second = true;
    return putBackAgain;
  });
  await flush();
  expect(second).toBe(false);
  await putBack();
  const putBackAgain = await settingAside;
  expect(store.get().trackVolumes.lead).toBe(1);
  await putBackAgain();
  expect(store.get().trackVolumes.lead).toBeCloseTo(0.2);
});

it('stops a song that plays before it is put aside', async () => {
  const seam = await open();
  await seam.player.play();
  await seam.run(200);
  const settingAside = seam.player.setAside();
  await seam.run(100);
  const putBack = await settingAside;
  expect(seam.store.get().transport.playing).toBe(false);
  const stoppedAt = seam.position.read();
  seam.player.seek(5 * rate, 'subtitle');
  await putBack();
  expect(seam.position.read()).toBe(stoppedAt);
});
