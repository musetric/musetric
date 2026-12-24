import { pitchStepSeconds } from '@musetric/spectrogram';
import { describe, expect, it } from 'vitest';
import { createOctaveJudge } from '../octaveJudge.js';

const hopSeconds = 0.005;
const hopsHeard = 20;
const phraseSeconds = 3;
const restSeconds = 1;
const songSeconds = 60;
const turnSeconds = phraseSeconds + restSeconds;
const melody = [60, 62, 64, 65, 67, 64];

const readLead = (seconds: number): number =>
  seconds % turnSeconds < phraseSeconds
    ? melody[Math.floor(seconds / 0.5) % melody.length]
    : 0;

const lead = Array.from(
  { length: songSeconds / pitchStepSeconds },
  (_, index) => 100 * readLead(index * pitchStepSeconds),
);

type Singer = (phrase: number, hop: number) => number;

const wrongEvery =
  (hops: number, wrong: number, right: number): Singer =>
  (_, hop) =>
    hop % hops === 0 ? wrong : right;

const sing = (away: Singer, from = 0) => {
  const judge = createOctaveJudge();
  let sung = 0;
  const count = (songSeconds - from) / hopSeconds;
  for (let first = 0; first < count; first += hopsHeard) {
    const semitones = Array.from({ length: hopsHeard }, (_, index) => {
      const seconds = from + (first + index) * hopSeconds;
      const note = readLead(seconds);
      const phrase = Math.floor(seconds / turnSeconds);
      return note > 0 ? note + away(phrase, first + index) : 0;
    });
    sung += hopSeconds * semitones.filter((semitone) => semitone > 0).length;
    const octave = judge.hear(
      {
        startSeconds: from + first * hopSeconds,
        stepSeconds: hopSeconds,
        semitones,
      },
      lead,
    );
    if (octave !== undefined) {
      return { octave, sung };
    }
  }
  return undefined;
};

describe('the judge of the octave', () => {
  it.each([
    ['an octave lower', -12, -1],
    ['an octave higher', 12, 1],
    ['two semitones off an octave lower', -14, -1],
  ])('hears a voice %s after 4 s of singing', (_, away, octave) => {
    const heard = sing(() => away);
    expect(heard?.octave).toBe(octave);
    expect(heard?.sung).toBeGreaterThan(4 - hopSeconds);
    expect(heard?.sung).toBeLessThan(4 + 2 * hopsHeard * hopSeconds);
  });

  it('hears it when one pitch in ten is found an octave off', () => {
    expect(sing(wrongEvery(10, 0, -12))?.octave).toBe(-1);
  });

  it.each<[string, Singer]>([
    ['in tune', () => 0],
    ['a fifth lower', () => -7],
    ['a fourth higher', () => 5],
    ['two octaves lower', () => -24],
    [
      'an octave lower in one phrase of three',
      (phrase) => (phrase % 3 === 1 ? -12 : 0),
    ],
    [
      'an octave lower in every second phrase',
      (phrase) => (phrase % 2 === 1 ? -12 : 0),
    ],
    ['in tune with three pitches in ten found wrong', wrongEvery(3, -12, 0)],
  ])('says nothing of a voice %s', (_, away) => {
    expect(sing(away)).toBeUndefined();
  });

  it('forgets the singing in tune after twenty seconds', () => {
    const heard = sing((phrase) => (phrase < 3 ? 0 : -12));
    expect(heard?.octave).toBe(-1);
    expect(heard?.sung).toBeGreaterThan(9 + 4);
  });

  it('counts on when a loop goes back', () => {
    const judge = createOctaveJudge();
    const hear = (startSeconds: number, seconds: number) =>
      judge.hear(
        {
          startSeconds,
          stepSeconds: hopSeconds,
          semitones: Array.from(
            { length: seconds / hopSeconds },
            (_, index) => readLead(startSeconds + index * hopSeconds) - 12,
          ),
        },
        lead,
      );
    expect(hear(0, 2.5)).toBeUndefined();
    expect(hear(0, 2.5)).toBe(-1);
  });

  it('says nothing where the lead is silent', () => {
    const judge = createOctaveJudge();
    const octave = judge.hear(
      {
        startSeconds: 0,
        stepSeconds: hopSeconds,
        semitones: Array.from({ length: 2000 }, () => 50),
      },
      [],
    );
    expect(octave).toBeUndefined();
  });
});
