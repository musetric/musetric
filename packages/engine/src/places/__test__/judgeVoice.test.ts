import { describe, expect, it } from 'vitest';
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

  it('is far off only where an arrow stands', () => {
    const [, , third] = notes.filter((note) => note.phrase === 3);
    const oneShortNote: Singing = {
      centsAt: (_, seconds) =>
        seconds >= third.start && seconds < third.start + 0.2 ? 300 : 0,
    };

    expect(judgeSung(oneShortNote).arrows).toEqual([]);
    expect(listInPhrase(oneShortNote, 3)).not.toContain('far');
  });

  it('points from what was sung to the note', () => {
    const [arrow, ...others] = judgeSung({
      centsAt: inPhrase(3, 200),
    }).arrows;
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
      judgeSung(singing).arrows.map((arrow) => arrow.turn);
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
