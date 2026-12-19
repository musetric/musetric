import { expect, it } from 'vitest';
import {
  type GainedPiece,
  pieceGain,
  type RecordingPiece,
} from '../../player/recordingPieces.cross.js';
import { readCrossed } from '../takeCrossing.worker.js';
import { type HeldTake } from '../takePages.worker.js';

const rate = 48000;
const hertz = 240;
const period = rate / hertz;
const level = 0.25;
const songFrames = 24000;
const fadeFrames = 256;

const fade = (frame: number, reach: number) => {
  if (frame >= reach) {
    return 0;
  }
  const left = 1 - (frame + 1) / (reach + 1);
  return left * left * (3 - 2 * left);
};

const note = (songFrame: number) =>
  level * Math.sin((2 * Math.PI * hertz * songFrame) / rate);

const sungRun = (from: number, frames: number) => {
  const reach = Math.min(fadeFrames, frames);
  return Float32Array.from({ length: frames }, (_, frame) => {
    const rising = 1 - fade(frame, fadeFrames);
    const falling =
      frame >= frames - reach ? fade(frame - (frames - reach), reach) : 1;
    return note(from + frame) * rising * falling;
  });
};

type Sung = { startFrame: number; shift?: number; samples: Float32Array };
const sing = (from: number, frames: number): Sung => ({
  startFrame: from,
  samples: sungRun(from, frames),
});

const singLate = (from: number, frames: number, delay: number): Sung => ({
  startFrame: from,
  shift: -delay,
  samples: sungRun(from - delay, frames),
});

const holdTake = (runs: Sung[], gainDb: number): HeldTake => ({
  takeId: 'take',
  tempo: 1,
  transpose: 0,
  octave: 0,
  gainDb,
  runs: runs.map((run) => ({
    startFrame: run.startFrame,
    frameCount: run.samples.length,
    shift: run.shift ?? 0,
  })),
  read: (run, from, to) =>
    Float32Array.from(
      runs[run].samples.subarray(from, Math.min(to, runs[run].samples.length)),
    ),
});

type StoredPiece = RecordingPiece & GainedPiece & { samples: Float32Array };

const store = (sung: Sung): StoredPiece => ({
  songStartFrame: sung.startFrame,
  tempo: 1,
  frameCount: sung.samples.length,
  gainDb: 0,
  samples: sung.samples,
});

const lay = async (runs: Sung[], pieces: StoredPiece[] = [], gainDb = 0) => {
  const take = holdTake(runs, gainDb);
  const under = {
    pieces,
    read: async (piece: StoredPiece, from: number, to: number) =>
      Promise.resolve(piece.samples.slice(from, to)),
  };
  const laid = new Float32Array(songFrames);
  for (const piece of pieces) {
    laid.set(
      piece.samples.map((sample) => sample * pieceGain(piece)),
      piece.songStartFrame,
    );
  }
  for (const [index, run] of take.runs.entries()) {
    const samples = await readCrossed(take, under, index, {
      from: 0,
      to: run.frameCount,
      signal: new AbortController().signal,
    });
    laid.set(
      samples.map((sample) => sample * pieceGain(take)),
      run.startFrame + run.shift,
    );
  }
  return laid;
};

const expectNoteThrough = (laid: Float32Array, join: number) => {
  const own = level / Math.SQRT2;
  const first = join - 4 * period;
  const last = join + 3 * period;
  for (let from = first; from < last; from += 8) {
    let energy = 0;
    for (let frame = from; frame < from + period; frame += 1) {
      energy += laid[frame] ** 2;
    }
    const off = 20 * Math.log10(Math.sqrt(energy / period) / own);
    expect(
      Math.abs(off),
      `the note at ${String(from)} around ${String(join)}`,
    ).toBeLessThanOrEqual(1);
  }
  const ownStep = 2 * level * Math.sin((Math.PI * hertz) / rate);
  let step = 0;
  for (let frame = first + 1; frame < last + period; frame += 1) {
    step = Math.max(step, Math.abs(laid[frame] - laid[frame - 1]));
  }
  expect(step).toBeLessThanOrEqual(ownStep + 1e-4);
};

it('keeps the level of a note through a landing on the take', async () => {
  const laid = await lay([sing(2000, 10000), sing(8000, 12000)]);

  expectNoteThrough(laid, 8000);
});

it('keeps the level of a note where a run ends inside earlier audio', async () => {
  const laid = await lay([
    sing(2000, 18000),
    sing(6000, 6000),
    sing(9000, 300),
  ]);

  for (const join of [6000, 9000, 9300, 12000]) {
    expectNoteThrough(laid, join);
  }
});

it('keeps the level of a note through a landing on an earlier take', async () => {
  const laid = await lay([sing(6000, 6000)], [store(sing(2000, 18000))]);

  for (const join of [6000, 12000]) {
    expectNoteThrough(laid, join);
  }
});

it('keeps the level of a note through a landing on an earlier take of another gain', async () => {
  const louder = 12;
  const sung = sing(6000, 6000);
  const recorded = {
    ...sung,
    samples: sung.samples.map((sample) => sample / 10 ** (louder / 20)),
  };

  const laid = await lay([recorded], [store(sing(2000, 18000))], louder);

  for (const join of [6000, 12000]) {
    expectNoteThrough(laid, join);
  }
});

const phases = Array.from({ length: 16 }, (_, phase) =>
  Math.round((phase * period) / 16),
);

it.each(phases)(
  'keeps the level of a note through a landing the host moved by %d frames on the take',
  async (delay) => {
    const laid = await lay([sing(2000, 10000), singLate(8000, 12000, delay)]);

    expectNoteThrough(laid, 8000 - delay);
  },
);

it.each(phases)(
  'keeps the level of a note through a landing the host moved by %d frames on an earlier take',
  async (delay) => {
    const laid = await lay(
      [singLate(6000, 6000, delay)],
      [store(sing(2000, 18000))],
    );

    expectNoteThrough(laid, 6000 - delay);
  },
);

it('keeps a run whole where a moved run lies on its end, as the host does', async () => {
  const first = { startFrame: 0, samples: new Float32Array(400).fill(0.5) };
  const moved = {
    startFrame: 406,
    shift: -6,
    samples: new Float32Array(400).fill(0.25),
  };
  const stored = store({
    startFrame: 0,
    samples: new Float32Array(800).fill(0.75),
  });

  const laid = await lay([first, moved], [stored]);

  expect(laid[399]).toBeCloseTo(0.5, 2);
  expect(laid[400]).toBeCloseTo(0.25, 2);
});

it('keeps a run whole where the next run goes on from its end', async () => {
  const first = { startFrame: 0, samples: new Float32Array(400).fill(0.5) };
  const next = { startFrame: 400, samples: new Float32Array(400).fill(0.25) };
  const stored = store({
    startFrame: 0,
    samples: new Float32Array(800).fill(0.75),
  });

  const laid = await lay([first, next], [stored]);

  expect(laid[399]).toBeCloseTo(0.5, 2);
  expect(laid[400]).toBeCloseTo(0.25, 2);
});
