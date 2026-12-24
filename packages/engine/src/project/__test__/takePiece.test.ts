import { expect, it } from 'vitest';
import { type SungWithSinger } from '../sungPages.worker.js';
import { takePieceStepSeconds } from '../takePiece.cross.js';
import { readTakePiece } from '../takePiece.worker.js';
import { type TakeSource } from '../takeTracks.worker.js';

const rate = 8000;
const songSeconds = 60;
const pageSeconds = 2;

type Word = { from: number; to: number };

const isSung = (words: readonly Word[], seconds: number) =>
  words.some((word) => seconds >= word.from && seconds < word.to);

const createVoice = (words: readonly Word[], tempo = 1) => {
  const frameCount = (songSeconds / tempo) * rate;
  return Float32Array.from({ length: frameCount }, (_, index) =>
    isSung(words, (index / rate) * tempo)
      ? 0.5 * Math.sin((2 * Math.PI * 200 * index) / rate)
      : 0,
  );
};

const pageStarts = (frameCount: number) =>
  Array.from(
    { length: Math.ceil(frameCount / (pageSeconds * rate)) },
    (_, index) => index * pageSeconds * rate,
  );

const cutPage = (samples: Float32Array, index: number) => {
  const startFrame = index * pageSeconds * rate;
  const page = samples.slice(startFrame, startFrame + pageSeconds * rate);
  return { index, startFrame, frameCount: page.length, page };
};

const createSource = (samples: Float32Array, tempo: number): TakeSource => ({
  key: 'take',
  takeId: 'take',
  songStartFrame: 0,
  movedFrames: 0,
  tempo,
  transpose: 0,
  octave: 0,
  gainDb: 0,
  correctionDb: 0,
  frameCount: samples.length,
  pageStarts: pageStarts(samples.length),
  read: async (index) => {
    const { page, ...place } = cutPage(samples, index);
    return Promise.resolve({ ...place, samples: page });
  },
});

const singTogether = (
  singer: readonly Word[],
  take: readonly Word[],
  tempo = 1,
): SungWithSinger => {
  const lead = createVoice(singer);
  return {
    sources: [createSource(createVoice(take, tempo), tempo)],
    lead: {
      read: async (index) => {
        const { page, ...place } = cutPage(lead, index);
        return Promise.resolve({ id: 0, ...place, mean: page });
      },
    },
    layout: { frameCount: lead.length, pageStarts: pageStarts(lead.length) },
    sampleRate: rate,
  };
};

const later = (words: readonly Word[], seconds: number) =>
  words.map((word) => ({ from: word.from + seconds, to: word.to + seconds }));

const findOnset = (levels: readonly number[], from: number) =>
  levels.findIndex((level, index) => index >= from && level > 0.5);

const line = [
  { from: 40.5, to: 41 },
  { from: 41.2, to: 42.1 },
  { from: 42.4, to: 43 },
];

it.each([1, 0.8])(
  'shows how far a take at tempo %s lies from the singer',
  async (tempo) => {
    const late = 0.2;
    const sung = singTogether(line, later(line, late), tempo);

    const piece = await readTakePiece(sung, new AbortController().signal);

    if (!piece) {
      throw new Error('No piece was found');
    }
    const from = piece.startFrame / rate;
    const to = from + piece.frameCount / rate;
    expect(from).toBeLessThanOrEqual(line[0].from);
    expect(to).toBeGreaterThanOrEqual(line[2].to);
    expect(piece.singer).toHaveLength(piece.take.length);
    const onset = findOnset(piece.singer, 0);
    const heard =
      from + onset * takePieceStepSeconds - piece.leadInFrameCount / rate;
    expect(heard).toBeCloseTo(line[0].from, 1);
    const behind = findOnset(piece.take, 0) - onset;
    expect(behind * takePieceStepSeconds).toBeCloseTo(late, 1);
  },
);

it('takes the piece from the last half a minute of the take', async () => {
  const early = later(line, -36);
  const words = [...early, ...line];

  const piece = await readTakePiece(
    singTogether(words, words),
    new AbortController().signal,
  );

  expect((piece?.startFrame ?? 0) / rate).toBeGreaterThan(39);
});

it('finds no piece where the singer and the take are never heard together', async () => {
  const sung = singTogether(line, later(line, 8));

  const piece = await readTakePiece(sung, new AbortController().signal);

  expect(piece).toBeUndefined();
});
