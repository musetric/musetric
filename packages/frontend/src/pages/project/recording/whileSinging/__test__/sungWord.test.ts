import { goalOverSingerDb, type HeardRun } from '@musetric/engine';
import { describe, expect, it } from 'vitest';
import { hearSinging, type Singing } from '../sungWord.js';

const leadDb = -20;
const goalDb = leadDb + goalOverSingerDb;
const lineBlocks = 40;
const pauseBlocks = 10;

const sungAt = (level: number, blocks: number) =>
  Array.from({ length: blocks }, (_, block) =>
    block % (lineBlocks + pauseBlocks) < lineBlocks ? level : -80,
  );

const singer = {
  lead: { blockSeconds: 0.1, lufs: sungAt(leadDb, 1000) },
  wantedDb: 0,
};

const runAs = (lufs: number[], broken: number[] = []): HeardRun => ({
  songSeconds: 0,
  tempo: 1,
  lufs,
  topDb: lufs.map((_, block) => (broken.includes(block) ? 0 : -6)),
});

const sing = (lufs: number[], broken: number[] = []) => {
  const words: Singing['word'][] = [];
  let singing: Singing = { farTimes: 0 };
  for (let length = 10; length <= lufs.length; length += 10) {
    singing = hearSinging(singing, runAs(lufs.slice(0, length), broken), {
      gainDb: 0,
      singer,
    });
    words.push(singing.word);
  }
  return words;
};

describe('the word while singing', () => {
  it.each([
    ['12 dB too quiet', -12],
    ['11 dB too loud', 11],
  ])('says %s after a line, and says it still', (_, offsetDb) => {
    const words = sing(sungAt(goalDb + offsetDb, 300));
    expect(words.slice(0, 3)).toEqual([undefined, undefined, undefined]);
    const said = words.at(7);
    expect(said?.kind === 'far' && Math.round(said.offsetDb)).toBe(offsetDb);
    expect(new Set(words.slice(7)).size).toBeLessThanOrEqual(2);
  });

  it.each([-9, 0, 9])('leaves %i dB aside for the end of the take', (db) => {
    const words = sing(sungAt(goalDb + db, 300));
    expect(words.every((word) => word === undefined)).toBe(true);
  });

  it.each([-14, 14])('goes once it is mended, after %i dB', (db) => {
    const lufs = sungAt(goalDb + db, 150).concat(sungAt(goalDb, 150));
    const words = sing(lufs);
    expect(words[14]?.kind).toBe('far');
    expect(words[24]).toBeUndefined();
  });

  it('says an overload first, until ten seconds pass without one', () => {
    const lufs = sungAt(goalDb + 12, 300);
    const words = sing(lufs, [80, 81, 82]).map((word) => word?.kind);
    expect(words[7]).toBe('far');
    expect(words[8]).toBe('broken');
    expect(words[17]).toBe('broken');
    expect(words[18]).not.toBe('broken');
  });

  it('says an overload where nothing can be told against a singer', () => {
    const run = runAs(sungAt(leadDb + 12, 100), [10, 11, 12]);
    const deaf = hearSinging({ farTimes: 0 }, run, { gainDb: 0 });
    expect(deaf.word).toEqual({ kind: 'broken' });
    const quiet = runAs(sungAt(leadDb - 20, 100));
    expect(hearSinging(deaf, quiet, { gainDb: 0 }).word).toBeUndefined();
  });
});
