import { describe, expect, it } from 'vitest';
import { listArrowsWithin } from '../arrowsWithin.cross.js';
import { type SongSpan } from '../coverage.es.js';
import { judgeVoice } from '../judgeVoice.cross.js';
import { createLiveVoice } from '../liveVoice.js';
import {
  notes,
  phrases,
  sing,
  type Singing,
  songSeconds,
  stepSeconds,
} from './singing.js';

const lead = sing();
const words = notes.map((note) => ({ start: note.start, end: note.end }));

const judgeSung = (singing: Singing) =>
  judgeVoice({
    stepSeconds,
    lead,
    recording: sing(singing),
    phrases,
    pieces: [{ start: 0, end: songSeconds, takeId: 'take' }],
    words,
  }).voice;

const inPhrase = (index: number, value: number) => (phrase: number) =>
  phrase === index ? value : 0;

const [, , third] = notes.filter((note) => note.phrase === 3);
const shortSpan = { start: third.start, end: third.start + 0.14 };

const listShown = (singing: Singing) =>
  listArrowsWithin(judgeSung(singing).arrows, { start: 0, end: songSeconds });

const isIn = (span: SongSpan, seconds: number) =>
  seconds >= span.start && seconds < span.end;

const listInPhrase = (singing: Singing, index: number) => {
  const { start, end } = phrases[index];
  return judgeSung(singing)
    .stretches.filter((stretch) => stretch.start < end && stretch.end > start)
    .map((stretch) => stretch.closeness);
};

describe('judgeVoice', () => {
  it('tells how close to the notes the voice is', () => {
    expect(listInPhrase({}, 3)).toEqual(['near']);
    expect(listInPhrase({ centsAt: inPhrase(3, 60) }, 3)).not.toContain('far');
    expect(listInPhrase({ centsAt: inPhrase(3, 200) }, 3)).toEqual(['far']);
    expect(listInPhrase({ centsAt: inPhrase(3, 200) }, 4)).toEqual(['near']);
    expect(listInPhrase({ isSung: (phrase) => phrase !== 3 }, 3)).toEqual([]);
  });

  it('puts an arrow at a short red note and nowhere else', () => {
    const { stretches, arrows } = judgeSung({
      centsAt: (_, seconds) => (isIn(shortSpan, seconds) ? 300 : 0),
    });
    const far = stretches.filter((stretch) => stretch.closeness === 'far');

    expect(arrows).toHaveLength(1);
    expect(isIn(shortSpan, arrows[0].tail.seconds)).toBe(true);
    expect(arrows[0].closeness).toBe('far');
    expect(far).toHaveLength(1);
    expect(isIn(far[0], arrows[0].tail.seconds)).toBe(true);
  });

  it('points at the red note and not at the longer yellow one beside it', () => {
    const { arrows } = judgeSung({
      centsAt: (phrase, seconds) =>
        inPhrase(3, isIn(shortSpan, seconds) ? -300 : -90)(phrase),
    });
    const [arrow, ...others] = listArrowsWithin(arrows, phrases[3]);
    const [beside, ...rest] = listArrowsWithin(arrows, {
      start: shortSpan.end + 0.1,
      end: phrases[3].end,
    });

    expect(others).toEqual([]);
    expect(isIn(shortSpan, arrow.tail.seconds)).toBe(true);
    expect(arrow.closeness).toBe('far');
    expect(rest).toEqual([]);
    expect(beside.turn).toBe('up');
    expect(beside.closeness).toBe('off');
  });

  it('gives no arrow to a blip of the pitch far over the voice', () => {
    expect(
      judgeSung({
        centsAt: (_, seconds) => (isIn(shortSpan, seconds) ? 3000 : 0),
      }).arrows,
    ).toEqual([]);
  });

  it('points from what was sung to the note', () => {
    const [arrow, ...others] = listShown({ centsAt: inPhrase(3, 200) });
    const { tail, head, wordIndex = -1 } = arrow;
    const note = notes[wordIndex];

    expect(others).toEqual([]);
    expect(arrow.turn).toBe('down');
    expect(tail.seconds).toBe(head.seconds);
    expect(tail.cents - head.cents).toBeCloseTo(200, 0);
    expect(Math.abs(head.cents - note.cents)).toBeLessThan(25);
    expect(head.seconds).toBeGreaterThan(note.start);
    expect(head.seconds).toBeLessThan(note.end);
  });

  it('points to the note of the octave that the line is sung in', () => {
    const turn = (singing: Singing) =>
      listShown(singing).map((arrow) => arrow.turn);
    const lowKey = (phrase: number) => (phrase % 2 ? -560 : -640);

    expect(new Set(turn({ centsAt: lowKey }))).toEqual(new Set(['up']));
    expect(
      turn({ centsAt: (phrase) => (phrase === 3 ? 300 : 0) - 1200 }),
    ).toEqual(['down']);
  });

  it('points from when a phrase was sung to when it is due', () => {
    const [arrow] = judgeSung({ lateAt: inPhrase(3, 0.3) }).arrows;
    const { tail, head } = arrow;

    expect(arrow.turn).toBe('left');
    expect(tail.cents).toBe(head.cents);
    expect(tail.seconds - head.seconds).toBeCloseTo(0.3, 1);
    expect(head.seconds).toBeCloseTo(phrases[3].start, 1);
  });
});

describe('createLiveVoice', () => {
  const range = {
    fromFrame: 48_000 * phrases[3].start,
    toFrame: 48_000 * phrases[3].end,
  };

  it('tells the voice as it comes, and never far off', () => {
    const recording = sing({ centsAt: inPhrase(3, 200) });
    const live = createLiveVoice(lead);
    live.begin(range);
    const hear = (startSeconds: number) => {
      const from = Math.round(startSeconds / stepSeconds);
      const semitones = Array.from(
        recording.subarray(from, from + 10),
        (cents) => cents / 100,
      );
      return live.hear({ startSeconds, stepSeconds, semitones, takeOctave: 0 });
    };
    const heard = Array.from({ length: 60 }, (_, index) =>
      hear(phrases[3].start - 0.5 + index / 10),
    );
    const ends = heard.map((stretches) => stretches.at(-1)?.end ?? 0);

    expect(new Set(heard.flat().map((item) => item.closeness))).toEqual(
      new Set(['off']),
    );
    expect(ends.slice(0, 5)).toEqual([0, 0, 0, 0, 0]);
    expect(ends[14]).toBeCloseTo(phrases[3].start + 1, 0);
    expect(ends.at(-1)).toBeLessThanOrEqual(phrases[3].end);
  });
});
