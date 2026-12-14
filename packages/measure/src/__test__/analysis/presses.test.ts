import { describe, expect, it } from 'vitest';
import { type PressesRun } from '../pressesRun.js';
import { endsWithoutPage, keepsWhatWasSung } from './presses.js';

const sampleRate = 48000;

const toFrame = (seconds: number) => Math.round(seconds * sampleRate);

const createRun = (
  pressed: [press: string, cursorSeconds: number, toSeconds?: number][],
  kept: [fromSeconds: number, toSeconds: number][],
  refusal?: string,
): PressesRun => ({
  sampleRate,
  frameCount: toFrame(200),
  pressed: pressed.map(([press, cursorSeconds, toSeconds], index) => ({
    at: index,
    press,
    frameIndex: toFrame(cursorSeconds),
    toFrame: toSeconds === undefined ? undefined : toFrame(toSeconds),
  })),
  frames: [],
  refused: [],
  ended: { playing: false, recording: false, player: 'success', refusal },
  pieces: kept.map(([fromSeconds, toSeconds]) => ({
    songStartFrame: toFrame(fromSeconds),
    frameCount: toFrame(toSeconds) - toFrame(fromSeconds),
    tempo: 1,
  })),
});

describe('keepsWhatWasSung', () => {
  const pressed: Parameters<typeof createRun>[0] = [
    ['record', 30],
    ['hold', 34.473],
    ['release', 34.528],
    ['hold', 36.973],
    ['seek', 37.029, 45],
    ['release', 45],
    ['seek', 47.448, 60],
    ['stopRecording', 62.436],
  ];

  it('joins the voice over a press that moved nothing and takes the sound already sent for sung', () => {
    const run = createRun(pressed, [
      [30, 37.035],
      [45, 47.517],
      [60, 62.453],
    ]);
    expect(keepsWhatWasSung(run)).toBe(undefined);
  });

  it('finds what was held in the take', () => {
    const run = createRun(pressed, [
      [30, 38.2],
      [45, 47.517],
      [60, 62.453],
    ]);
    expect(keepsWhatWasSung(run)).toBeTypeOf('string');
  });

  it('takes the singing through a busy page for one piece', () => {
    const busy: typeof pressed = [
      ['record', 30],
      ['busy', 34.455],
      ['stopRecording', 41.472],
    ];
    expect(keepsWhatWasSung(createRun(busy, [[30, 41.472]]))).toBe(undefined);
    expect(keepsWhatWasSung(createRun(busy, [[30, 34.455]]))).toBeTypeOf(
      'string',
    );
  });
});

describe('endsWithoutPage', () => {
  const pressed: Parameters<typeof createRun>[0] = [
    ['record', 30],
    ['busy', 34.46],
    ['stopRecording', 43.73],
  ];

  it('asks for the ten seconds after the page fell silent', () => {
    const ended = createRun(pressed, [[30, 44.42]], 'ended');
    const short = createRun(pressed, [[30, 40]], 'ended');
    expect(endsWithoutPage(ended)).toBe(undefined);
    expect(endsWithoutPage(short)).toBeTypeOf('string');
  });
});
