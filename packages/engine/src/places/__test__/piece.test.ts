import { describe, expect, it } from 'vitest';
import { type SongSpan } from '../coverage.es.js';
import { findPiece, findPieceEdges, getPieceStretch } from '../piece.es.js';

const stepSeconds = 0.01;
const duration = 20;
const stepCount = duration / stepSeconds;

type Note = SongSpan & { cents: number };

const held: Note = { start: 2, end: 18, cents: 5000 };

type Voice = {
  notes: Note[];
  dips?: number[];
  words?: SongSpan[];
};

const hear = (voice: Voice) => {
  const { notes, dips = [], words = [] } = voice;
  const pitch = new Float32Array(stepCount);
  const level = new Float32Array(stepCount).fill(0.0001);
  for (const note of notes) {
    const from = Math.round(note.start / stepSeconds);
    const to = Math.round(note.end / stepSeconds);
    pitch.fill(note.cents, from, to);
    level.fill(0.5, from, to);
  }
  for (const dip of dips) {
    const step = Math.round(dip / stepSeconds);
    level.fill(0.1, step - 3, step + 4);
  }
  return { pitch, level, words };
};

const read = (place: SongSpan, voice: Voice) => {
  const { pitch, level, words } = hear(voice);
  const stretch = getPieceStretch(place, duration);
  const cut = (line: Float32Array) =>
    line.subarray(
      Math.round(stretch.start / stepSeconds),
      Math.round(stretch.end / stepSeconds),
    );
  return {
    ...stretch,
    duration,
    stepSeconds,
    pitch: cut(pitch),
    level: cut(level),
    words,
  };
};

const listSigns = (place: SongSpan, voice: Voice) => {
  const { from, to } = findPieceEdges(place, read(place, voice));
  return [from.signs.at(0), to.signs.at(0)];
};

const expectPiece = (piece: SongSpan, start: number, end: number) => {
  expect(piece.start).toBeCloseTo(start, 1);
  expect(piece.end).toBeCloseTo(end, 1);
};

const trill: Note[] = Array.from({ length: 16 }, (_, index) => ({
  start: 2 + index,
  end: 3 + index,
  cents: index % 2 ? 5200 : 5000,
}));

describe('findPiece', () => {
  it('ends in the rests around the place, with air for a breath', () => {
    const place = { start: 9.4, end: 10.6 };
    const voice = {
      notes: [
        { start: 5, end: 8, cents: 5000 },
        { start: 9, end: 11.2, cents: 5000 },
        { start: 11.4, end: 15, cents: 5000 },
      ],
    };

    expectPiece(findPiece(place, read(place, voice)), 8.7, 11.4);
    expect(listSigns(place, voice)).toEqual(['rest', 'rest']);
  });

  it('gives a short word between long rests more air, never the next word', () => {
    const place = { start: 9, end: 9.4 };
    const voice = {
      notes: [
        { start: 5, end: 8, cents: 5000 },
        { start: 9, end: 9.4, cents: 5000 },
        { start: 10.4, end: 15, cents: 5000 },
      ],
    };

    expectPiece(findPiece(place, read(place, voice)), 8.5, 9.9);
  });

  it('ends at the dips of a voice that never rests', () => {
    const place = { start: 9.3, end: 10.5 };
    const voice = { notes: [held], dips: [6, 9, 11, 14] };

    expectPiece(findPiece(place, read(place, voice)), 9, 11);
    expect(listSigns(place, voice)).toEqual(['dip', 'dip']);
  });

  it('ends at a break of the pitch line where the voice holds its level', () => {
    const place = { start: 9.3, end: 10.8 };
    const voice = {
      notes: [
        held,
        { start: 9, end: 9.06, cents: 7600 },
        { start: 11, end: 11.06, cents: 0 },
      ],
    };

    expectPiece(findPiece(place, read(place, voice)), 9, 11);
    expect(listSigns(place, voice)).toEqual(['break', 'break']);
  });

  it('ends at the start of a word where nothing is heard between', () => {
    const place = { start: 9.3, end: 10.8 };
    const voice = {
      notes: [held],
      words: [
        { start: 7, end: 9 },
        { start: 9, end: 11 },
        { start: 11, end: 13 },
      ],
    };

    expectPiece(findPiece(place, read(place, voice)), 9, 11);
    expect(listSigns(place, voice)).toEqual(['word', 'word']);
  });

  it('ends at a step between the notes of one long word', () => {
    const place = { start: 9.2, end: 10.8 };
    const voice = { notes: trill, words: [{ start: 2, end: 18 }] };

    expectPiece(findPiece(place, read(place, voice)), 9, 11);
    expect(listSigns(place, voice)).toEqual(['step', 'step']);
  });

  it('stays at the edges of the place inside one held note', () => {
    const place = { start: 9, end: 10.5 };
    const voice = { notes: [held], words: [{ start: 2, end: 18 }] };

    expect(findPiece(place, read(place, voice))).toEqual(place);
  });

  it('goes no further than 1.5 s beside a long place', () => {
    const place = { start: 8, end: 11 };
    const voice = { notes: [held], dips: [6, 13] };

    expect(findPiece(place, read(place, voice))).toEqual(place);
  });

  it('ends with the song', () => {
    const notes = [{ start: 0, end: duration, cents: 5000 }];

    const first = { start: 0.4, end: 1.8 };
    expectPiece(findPiece(first, read(first, { notes, dips: [2.1] })), 0, 2.1);
    const last = { start: 18.2, end: 19.6 };
    expectPiece(
      findPiece(last, read(last, { notes, dips: [17.9] })),
      17.9,
      duration,
    );
  });

  it('gives two places near each other a piece each', () => {
    const voice = { notes: [held], dips: [7, 9, 11] };
    const left = { start: 7.3, end: 8.8 };
    const right = { start: 9.2, end: 10.7 };

    expectPiece(findPiece(left, read(left, voice)), 7, 9);
    expectPiece(findPiece(right, read(right, voice)), 9, 11);
  });

  it('does without the level of the voice', () => {
    const place = { start: 9.3, end: 10.5 };
    const voice = {
      notes: [held],
      dips: [9, 11],
      words: [
        { start: 9.1, end: 10.9 },
        { start: 10.9, end: 12 },
      ],
    };

    expectPiece(
      findPiece(place, { ...read(place, voice), level: undefined }),
      9.1,
      10.9,
    );
  });
});
