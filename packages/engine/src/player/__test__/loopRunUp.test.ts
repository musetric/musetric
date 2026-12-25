import { expect, it, onTestFinished } from 'vitest';
import { isTakeWriting, isTryWriting } from '../../loopState.js';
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
  const runSeconds = async (seconds: number) => {
    await seam.run(Math.round((seconds * rate) / 128));
    await seam.frame();
  };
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

it('shows a try as written from the start of the loop on, whether or not a sound has come', async () => {
  const seam = await open();
  await seam.recordTry();
  const isShownWritten = () => {
    const state = seam.store.get();
    const clock = seam.position.readClock();
    return [
      isTryWriting({ ...state, loopTryPhase: 'armed' }, clock),
      isTakeWriting({ ...state, loopTryPhase: 'armed' }, clock),
    ];
  };
  while (seam.phase() === 'armed') {
    const written = seam.readClock() >= 1;
    expect(isShownWritten()).toEqual([written, written]);
    await seam.runSeconds(0.02);
  }
  expect(isShownWritten()).toEqual([true, true]);
});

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

it('leaves the song where it is stopped once the count has ended', async () => {
  const seam = await open();
  await seam.recordTry();
  await seam.runSeconds(3.2);
  const stopping = seam.player.stop();
  await seam.runSeconds(0.2);
  await stopping;
  expect(seam.phase()).toBeUndefined();
  expect(seam.readClock()).toBeGreaterThan(1.1);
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

const pressed = [
  { when: 'before the microphone is open', seconds: undefined },
  { when: 'before the loop', seconds: 1 },
  { when: 'right before the loop', seconds: 2.8 },
];

it.each(
  pressed.flatMap((press) => [
    { ...press, song: 'stood', plays: false },
    { ...press, song: 'played', plays: true },
  ]),
)(
  'gives back a loop that $song when the count is taken back $when',
  async (press) => {
    const { seconds, plays } = press;
    const seam = await open();
    if (plays) {
      await seam.player.play();
      await seam.runSeconds(0.5);
    }
    let recording = Promise.resolve();
    if (seconds === undefined) {
      recording = seam.player.recordTry(1, tryPlan);
      await seam.runSeconds(0.1);
      expect(seam.phase()).toBe('armed');
    } else {
      await seam.recordTry();
      await seam.runSeconds(seconds);
    }
    const back = seam.player.takeBackTry();
    seam.microphone.open();
    await seam.runSeconds(0.4);
    await Promise.all([recording, back]);
    expect(seam.phase()).toBeUndefined();
    expect(seam.host).not.toContain('try.keep');
    expect(isPlaying(seam.store.get())).toBe(plays);
    if (plays) {
      expect(seam.readClock()).toBeGreaterThan(1.1);
      expect(seam.readClock()).toBeLessThan(1.5);
    } else {
      expect(seam.position.readClock()).toBe(line.fromFrame);
    }
  },
);

it('gives back a loop that stood when the count is taken back at once', async () => {
  const seam = await open();
  const recording = seam.player.recordTry(1, tryPlan);
  const back = seam.player.takeBackTry();
  seam.microphone.open();
  await seam.runSeconds(0.4);
  await Promise.all([recording, back]);
  expect(seam.host).toEqual([]);
  expect(isPlaying(seam.store.get())).toBe(false);
  expect(seam.position.readClock()).toBe(line.fromFrame);
});

it('plays a loop once more when it played once before the count', async () => {
  const seam = await open();
  await seam.player.replayRange();
  await seam.runSeconds(0.5);
  await seam.recordTry();
  await seam.runSeconds(1);
  const back = seam.player.takeBackTry();
  await seam.runSeconds(1);
  await back;
  expect(isPlaying(seam.store.get())).toBe(true);
  await seam.runSeconds(1.5);
  expect(isPlaying(seam.store.get())).toBe(false);
});

it.each([
  ['right after its start', 3.1],
  ['in its middle', 3.8],
])('lets the song go on when a try is dropped %s', async (_name, seconds) => {
  const seam = await open();
  await seam.recordTry();
  await seam.runSeconds(seconds);
  const sungTo = seam.readClock();
  expect(sungTo).toBeGreaterThan(1);
  const back = seam.player.takeBackTry();
  await seam.runSeconds(0.2);
  await back;
  expect(seam.host.at(-1)).toBe('try.drop');
  expect(isPlaying(seam.store.get())).toBe(true);
  expect(seam.readClock()).toBeGreaterThan(sungTo);
});
