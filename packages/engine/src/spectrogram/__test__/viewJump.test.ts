import { describe, expect, it } from 'vitest';
import { type SpectrogramTake } from '../protocol.cross.js';
import { createRecordingSource } from '../recordingSource.worker.js';
import { createViewJump, viewJumpWaitMs } from '../viewJump.worker.js';

const width = 480_000;
const at = (from: number) => ({ from, to: from + width });

describe('a jump of the spectrogram view', () => {
  it('keeps the drawn picture until the samples of the new place come', () => {
    const jump = createViewJump();
    jump.drawn(at(0));

    expect(jump.holds(at(4_320_000), true, 1_000)).toBe(true);
    expect(jump.holds(at(4_320_000), true, 1_016)).toBe(true);
    expect(jump.holds(at(4_320_000), false, 1_033)).toBe(false);
  });

  it('holds on a seek back of a moment while playing', () => {
    const jump = createViewJump();
    jump.drawn(at(1_440_000));

    expect(jump.holds(at(1_440_000 - 48_000), true, 0)).toBe(true);
  });

  it('never holds the view rolling with the song', () => {
    const jump = createViewJump();
    jump.drawn(at(1_440_000));

    expect(jump.holds(at(1_440_000 + 800), true, 0)).toBe(false);
  });

  it('draws what it has once the samples are late', () => {
    const jump = createViewJump();
    jump.drawn(at(0));

    expect(jump.holds(at(4_320_000), true, 0)).toBe(true);
    expect(jump.holds(at(4_320_000), true, viewJumpWaitMs - 1)).toBe(true);
    expect(jump.holds(at(4_320_000), true, viewJumpWaitMs)).toBe(false);
  });

  it('draws at once when nothing was drawn before', () => {
    const jump = createViewJump();

    expect(jump.holds(at(4_320_000), true, 0)).toBe(false);
    jump.drawn(at(0));
    jump.forget();
    expect(jump.holds(at(4_320_000), true, 0)).toBe(false);
  });
});

describe('the samples of the drawn takes at a place', () => {
  const take: SpectrogramTake = {
    key: 'sung',
    songStartFrame: 96_000,
    tempo: 1,
    transpose: 0,
    octave: 0,
    frameCount: 96_000,
    pageStarts: [0, 48_000],
  };

  it('are missing until each page under the place is in', () => {
    const source = createRecordingSource();
    source.setTakes({ takes: [take] });
    source.prepare(undefined);
    const span = { from: 120_000, to: 168_000 };

    expect(source.missing(span)).toBe(true);
    source.put(take.key, 0, new Float32Array(48_000));
    expect(source.missing(span)).toBe(true);
    source.put(take.key, 1, new Float32Array(48_000));
    expect(source.missing(span)).toBe(false);
    expect(source.missing({ from: 0, to: 90_000 })).toBe(false);
  });
});
