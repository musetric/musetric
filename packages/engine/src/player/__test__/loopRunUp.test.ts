import { expect, it, onTestFinished } from 'vitest';
import { isPlaying } from '../../state.js';
import { rate, tryPlan } from './player.fixtures.js';
import { createSeam, flush } from './seam.fixtures.js';

const line = { fromFrame: rate, toFrame: 3 * rate };

const open = async () => {
  const seam = await createSeam();
  onTestFinished(() => {
    seam.close();
  });
  seam.player.openLoop(line);
  const runSeconds = async (seconds: number) =>
    seam.run(Math.round((seconds * rate) / 128));
  return {
    ...seam,
    runSeconds,
    readClock: () => seam.position.readClock() / rate,
    phase: () => seam.store.get().loopTryPhase,
    recordTry: async () => {
      const recording = seam.player.recordTry(1, tryPlan);
      await runSeconds(0.1);
      seam.microphone.open();
      await flush();
      await recording;
    },
  };
};

it.each([
  ['a song that stands', false],
  ['a song that plays', true],
])(
  'takes %s to the run-up and records the loop from its start',
  async (_name, plays) => {
    const seam = await open();
    if (plays) {
      await seam.player.play();
      await seam.runSeconds(0.5);
    }
    await seam.recordTry();
    await seam.runSeconds(1);
    expect(seam.readClock()).toBeLessThan(-0.8);
    expect(seam.position.read()).toBe(0);
    expect(seam.phase()).toBe('armed');
    await seam.runSeconds(1.8);
    expect(seam.phase()).toBe('armed');
    await seam.runSeconds(0.6);
    expect(seam.phase()).toBe('writing');
    await seam.runSeconds(2);
    expect(seam.phase()).toBeUndefined();
    expect(seam.host).toEqual([
      'recording.start',
      'recording.finish',
      'try.keep',
    ]);
  },
);

it.each([
  ['drops a try stopped before its last word', 4.2, 'try.drop'],
  ['keeps a try stopped after its last word', 4.8, 'try.keep'],
])('%s', async (_name, seconds, settled) => {
  const seam = await open();
  await seam.recordTry();
  await seam.runSeconds(seconds);
  const stopping = seam.player.stop();
  await seam.runSeconds(0.2);
  await stopping;
  expect(seam.host.at(-1)).toBe(settled);
  expect(isPlaying(seam.store.get())).toBe(false);
});

it('puts the song at the start of the loop when the count is stopped', async () => {
  const seam = await open();
  await seam.recordTry();
  await seam.runSeconds(1);
  const stopping = seam.player.stop();
  await seam.runSeconds(0.2);
  await stopping;
  expect(seam.phase()).toBeUndefined();
  expect(seam.position.readClock()).toBe(line.fromFrame);
});

it.each([
  ['before the microphone is open', false],
  ['while it counts', true],
])('lets the song go where a press takes it %s', async (_name, counts) => {
  const seam = await open();
  if (counts) {
    await seam.recordTry();
    seam.player.seek(2 * rate, 'subtitle');
  } else {
    const recording = seam.player.recordTry(1, tryPlan);
    await flush();
    seam.player.seek(2 * rate, 'subtitle');
    expect(seam.phase()).toBeUndefined();
    seam.microphone.open();
    await seam.runSeconds(0.1);
    await recording;
  }
  await seam.runSeconds(0.2);
  expect(seam.phase()).toBeUndefined();
  expect(seam.host).not.toContain('try.keep');
  expect(seam.readClock()).toBeGreaterThanOrEqual(2);
  expect(isPlaying(seam.store.get())).toBe(counts);
});
