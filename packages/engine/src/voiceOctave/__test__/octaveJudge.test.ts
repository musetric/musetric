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

const sing = (away: Singer) => {
  const judge = createOctaveJudge();
  const heard: { octave: number; seconds: number }[] = [];
  const count = songSeconds / hopSeconds;
  for (let first = 0; first < count; first += hopsHeard) {
    const semitones = Array.from({ length: hopsHeard }, (_, index) => {
      const seconds = (first + index) * hopSeconds;
      const note = readLead(seconds);
      const phrase = Math.floor(seconds / turnSeconds);
      return note > 0 ? note + away(phrase, first + index) : 0;
    });
    const octave = judge.hear(
      { startSeconds: first * hopSeconds, stepSeconds: hopSeconds, semitones },
      lead,
    );
    if (octave !== undefined && octave !== heard.at(-1)?.octave) {
      heard.push({ octave, seconds: (first + hopsHeard) * hopSeconds });
    }
  }
  return heard;
};

describe('the judge of the octave', () => {
  it.each<[string, Singer, number]>([
    ['an octave lower', () => -12, -1],
    ['an octave higher', () => 12, 1],
    ["in the singer's octave", () => 0, 0],
    ['two semitones off an octave lower', () => -14, -1],
    ['with one pitch in ten found an octave off', wrongEvery(10, 0, -12), -1],
  ])('hears a voice %s in 3 s', (_, away, octave) => {
    expect(sing(away)).toEqual([{ octave, seconds: 3 }]);
  });

  it.each<[string, Singer]>([
    ['a fifth lower', () => -7],
    ['a fourth higher', () => 5],
    ['two octaves lower', () => -24],
    ['a sixth lower', (_, hop) => (hop % 200 < 100 ? -9 : -8)],
    ['a tenth higher', (_, hop) => (hop % 200 < 100 ? 15 : 16)],
  ])('says nothing of a voice %s', (_, away) => {
    expect(sing(away)).toEqual([]);
  });

  it('hears a change of octave in a take as soon', () => {
    const heard = sing((phrase) => (phrase === 3 || phrase === 4 ? -12 : 0));
    expect(heard.map((change) => change.octave)).toEqual([0, -1, 0]);
    expect(heard[1].seconds - 3 * turnSeconds).toBeLessThanOrEqual(3);
    expect(heard[2].seconds - 5 * turnSeconds).toBeLessThanOrEqual(3);
  });

  it('passes over an octave found wrong for a second', () => {
    const heard = sing((phrase, hop) =>
      phrase === 3 && hop % (turnSeconds / hopSeconds) < 1 / hopSeconds
        ? -12
        : 0,
    );
    expect(heard).toEqual([{ octave: 0, seconds: 3 }]);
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
    expect(hear(0, 2)).toBeUndefined();
    expect(hear(0, 2)).toBe(-1);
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
