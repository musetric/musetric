import { describe, expect, it } from 'vitest';
import { type SpectrogramTake } from '../protocol.cross.js';
import { createRecordingSource } from '../recordingSource.worker.js';
import { createTrackPages } from '../trackPages.worker.js';
import { createViewJump, viewJumpWaitMs } from '../viewJump.worker.js';

describe('a jump of the spectrogram view', () => {
  it('keeps the drawn picture until the samples of the new place come', () => {
    const jump = createViewJump();
    jump.drawn();

    expect(jump.holds(1, 1_000)).toBe(true);
    expect(jump.holds(1, 1_016)).toBe(true);
    expect(jump.holds(0, 1_033)).toBe(false);
  });

  it('draws at once when only a strip at the side is missing', () => {
    const jump = createViewJump();
    jump.drawn();

    expect(jump.holds(0.02, 0)).toBe(false);
  });

  it('draws what it has once the samples are late', () => {
    const jump = createViewJump();
    jump.drawn();

    expect(jump.holds(1, 0)).toBe(true);
    expect(jump.holds(1, viewJumpWaitMs - 1)).toBe(true);
    expect(jump.holds(1, viewJumpWaitMs)).toBe(false);
  });

  it('draws at once when nothing was drawn before', () => {
    const jump = createViewJump();

    expect(jump.holds(1, 0)).toBe(false);
    jump.drawn();
    jump.forget();
    expect(jump.holds(1, 0)).toBe(false);
  });
});

describe('the samples missing at a place', () => {
  it('are counted over the pages not read yet, within the place', () => {
    const pages = createTrackPages({
      frameCount: 144_000,
      pageStarts: [0, 48_000, 96_000],
    });
    pages.put(1, new Float32Array(48_000));

    expect(pages.missingFrames(24_000, 120_000)).toBe(48_000);
    expect(pages.missingFrames(48_000, 96_000)).toBe(0);
    expect(pages.takeWanted()).toEqual([0, 2]);
  });

  it('are counted in the song over the drawn takes', () => {
    const take: SpectrogramTake = {
      key: 'sung',
      songStartFrame: 96_000,
      tempo: 1,
      transpose: 0,
      octave: 0,
      frameCount: 96_000,
      pageStarts: [0, 48_000],
    };
    const source = createRecordingSource();
    source.setTakes({ takes: [take] });
    source.prepare(undefined);
    const span = { from: 120_000, to: 168_000 };

    expect(source.missingFrames(span)).toBe(48_000);
    source.put(take.key, 0, new Float32Array(48_000));
    expect(source.missingFrames(span)).toBe(24_000);
    source.put(take.key, 1, new Float32Array(48_000));
    expect(source.missingFrames(span)).toBe(0);
    expect(source.missingFrames({ from: 0, to: 90_000 })).toBe(0);
  });
});
