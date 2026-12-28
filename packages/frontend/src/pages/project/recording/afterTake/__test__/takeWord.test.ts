import { type TakeLoudness } from '@musetric/engine';
import { describe, expect, it } from 'vitest';
import {
  findTakeWord,
  type HeardWord,
  isNews,
  type SungTiming,
} from '../takeWord.js';

const heardAs = (kind: TakeLoudness['kind']): TakeLoudness => ({
  kind,
  leadSeconds: 20,
  sungSeconds: 20,
  heldSeconds: 20,
  offset: { offsetDb: 3, leastDb: -4, mostDb: 5 },
});

const even = heardAs('fine');

const sung = (patch: Partial<SungTiming>): SungTiming => ({
  lateSeconds: 0.15,
  latencySource: 'estimated',
  latencyConfirmed: false,
  ...patch,
});

const shift = { kind: 'shift', lateSeconds: 0.15, calibrated: false } as const;

describe('the word after a take', () => {
  it('names a shift after no voice and a far one, before an uneven one', () => {
    expect(findTakeWord(heardAs('none'), sung({}))?.kind).toBe('none');
    expect(findTakeWord(heardAs('far'), sung({}))?.kind).toBe('far');
    expect(findTakeWord(heardAs('uneven'), sung({}))).toEqual(shift);
  });

  it('names a shift of 0.12 s or more, late or early', () => {
    expect(findTakeWord(even, sung({ lateSeconds: 0.11 }))).toBeUndefined();
    expect(
      findTakeWord(even, sung({ lateSeconds: undefined })),
    ).toBeUndefined();
    expect(findTakeWord(even, sung({ lateSeconds: -0.12 }))).toEqual({
      ...shift,
      lateSeconds: -0.12,
    });
  });

  it('takes the shift for the way of singing once the output is calibrated', () => {
    const calibrated = sung({ latencySource: 'calibrated' });

    expect(findTakeWord(even, calibrated)).toEqual({
      ...shift,
      calibrated: true,
    });
    expect(
      findTakeWord(even, { ...calibrated, latencyConfirmed: true }),
    ).toBeUndefined();
  });

  it('tells an uneven take beside the singer, wherever the microphone was set by hand', () => {
    const uneven = findTakeWord(heardAs('uneven'), sung({ lateSeconds: 0 }), {
      gainDb: 20,
      asideDb: 5,
    });
    expect(uneven).toMatchObject({ leastDb: 1, mostDb: 10 });
  });

  it('names an even difference last, where the microphone can make up for it', () => {
    const steady = heardAs('steady');
    const inTime = sung({ lateSeconds: 0 });
    const word = { kind: 'steady', offsetDb: 3 };

    expect(findTakeWord(steady, inTime, { gainDb: 20, asideDb: 0 })).toEqual(
      word,
    );
    expect(findTakeWord(steady, sung({}), { gainDb: 20, asideDb: 0 })).toEqual(
      shift,
    );
    expect(findTakeWord(steady, inTime)).toBeUndefined();
    expect(
      findTakeWord(steady, inTime, { gainDb: -18, asideDb: 0 }),
    ).toBeUndefined();
  });

  it('says the same even difference once in a song', () => {
    const heard = (offsetDb: number, gainDb = 0): HeardWord => ({
      takeId: String(offsetDb),
      gainDb,
      word: { kind: 'steady', offsetDb },
    });
    const nothing: HeardWord = { takeId: 'fine', gainDb: 0, word: undefined };

    expect(isNews(heard(-2.5), [heard(-2.3), nothing])).toBe(false);
    expect(isNews(heard(-4.5), [heard(-2.3), nothing])).toBe(true);
    expect(isNews(heard(2.3), [heard(-2.3), nothing])).toBe(true);
    expect(isNews(heard(-2.5, 4), [heard(-2.3), nothing])).toBe(true);
  });

  it('says after each take how far aside it stands', () => {
    const heard: HeardWord = {
      takeId: 'take',
      gainDb: 0,
      word: { kind: 'far', offsetDb: 11 },
    };
    expect(isNews(heard, [heard])).toBe(true);
  });

  it('says the same shift again only when it changed by 0.05 s', () => {
    const heard = (lateSeconds: number, gainDb = 0): HeardWord => ({
      takeId: String(lateSeconds),
      gainDb,
      word: { ...shift, lateSeconds },
    });

    expect(isNews(heard(0.18, 6), [heard(0.15)])).toBe(false);
    expect(isNews(heard(0.21), [heard(0.15)])).toBe(true);
  });
});
