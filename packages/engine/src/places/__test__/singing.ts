import { type SongSpan } from '../coverage.es.js';

export const stepSeconds = 0.01;

const phraseCount = 10;
const phraseSeconds = 4;
const restSeconds = 1;
const vibratoCents = 20;
const vibratoHertz = 5.5;
const scale = [0, 200, 400, 500, 700, 900, 1100, 1200];
const lowestCents = 5000;

export const createChance = (seed: number) => {
  let state = seed;
  return () => {
    state = (state * 48271) % 2147483647;
    return state / 2147483647;
  };
};

export const phrases: SongSpan[] = Array.from(
  { length: phraseCount },
  (_, index) => {
    const start = 1 + index * (phraseSeconds + restSeconds);
    return { start, end: start + phraseSeconds };
  },
);

export const songSeconds = phrases[phraseCount - 1].end + 1;

type SungNote = SongSpan & {
  phrase: number;
  cents: number;
};

const createNotes = (): SungNote[] => {
  const chance = createChance(7);
  return phrases.flatMap((phrase, index) => {
    const notes: SungNote[] = [];
    let { start } = phrase;
    let degree = 3;
    while (phrase.end - start > 0.2) {
      const end = Math.min(phrase.end, start + 0.25 + 0.4 * chance());
      degree = (degree + 1 + Math.floor(chance() * 6)) % scale.length;
      notes.push({
        phrase: index,
        start,
        end: end - 0.04,
        cents: lowestCents + scale[degree],
      });
      start = end;
    }
    return notes;
  });
};

export const notes = createNotes();

const getVibrato = (seconds: number): number =>
  vibratoCents * Math.sin(2 * Math.PI * vibratoHertz * seconds);

export type Singing = {
  centsAt?: (phrase: number, seconds: number) => number;
  lateAt?: (phrase: number, seconds: number) => number;
  isSung?: (phrase: number) => boolean;
};

export const sing = (singing: Singing = {}): Float32Array => {
  const { centsAt = () => 0, lateAt = () => 0, isSung = () => true } = singing;
  const line = new Float32Array(songSeconds / stepSeconds);
  for (const note of notes.filter((item) => isSung(item.phrase))) {
    const late = Math.round(lateAt(note.phrase, note.start) / stepSeconds);
    const from = Math.round(note.start / stepSeconds);
    const to = Math.round(note.end / stepSeconds);
    for (let step = from; step < to; step += 1) {
      const seconds = step * stepSeconds;
      line[step + late] =
        note.cents + getVibrato(seconds) + centsAt(note.phrase, seconds);
    }
  }
  return line;
};

export type Glide = SongSpan & {
  from: number;
  to: number;
};

export const singInstead = (
  phrase: number,
  glides: readonly Glide[],
): Float32Array => {
  const line = sing({ isSung: (index) => index !== phrase });
  for (const { start, end, from, to } of glides) {
    const last = Math.round(end / stepSeconds);
    for (let step = Math.round(start / stepSeconds); step < last; step += 1) {
      const seconds = step * stepSeconds;
      const passed = (seconds - start) / (end - start);
      line[step] = from + (to - from) * passed + getVibrato(seconds);
    }
  }
  return line;
};
