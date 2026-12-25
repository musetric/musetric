import { describe, expect, it } from 'vitest';
import { type SpectrogramTake } from '../protocol.cross.js';
import { createRecordingSource } from '../recordingSource.worker.js';
import { createTrackPages } from '../trackPages.worker.js';
import { createViewJump, viewJumpWaitMs } from '../viewJump.worker.js';

const width = 168_000;
const at = (from: number, span = width) => ({ from, to: from + span });

const drawnAt = (from: number) => {
  const jump = createViewJump();
  expect(jump.holds(at(from), 0, 0)).toBe(false);
  jump.drawn();
  return jump;
};

describe('a jump of the spectrogram view', () => {
  it('keeps the drawn picture until the samples of the new place come', () => {
    const jump = drawnAt(2_812_800);

    expect(jump.holds(at(4_252_800), 1, 1_000)).toBe(true);
    expect(jump.holds(at(4_252_800), 1, 1_016)).toBe(true);
    expect(jump.holds(at(4_252_800), 0, 1_033)).toBe(false);
  });

  it('keeps it through play while the samples come', () => {
    const jump = drawnAt(2_812_800);

    expect(jump.holds(at(2_572_800), 1, 0)).toBe(true);
    expect(jump.holds(at(2_573_600), 1, 16)).toBe(true);
    expect(jump.holds(at(2_574_400), 0, 33)).toBe(false);
  });

  it('never holds a drag, a fling, a pinch or play', () => {
    const jump = drawnAt(2_812_800);
    let now = 0;
    const step = (from: number, span = width) => {
      now += 16;
      const held = jump.holds(at(from, span), 1, now);
      if (!held) {
        jump.drawn();
      }
      return held;
    };

    let place = 2_812_800;
    for (let index = 0; index < 60; index += 1) {
      place += 0.9 * width;
      expect(step(place)).toBe(false);
    }
    for (let index = 0; index < 30; index += 1) {
      place += 800;
      expect(step(place)).toBe(false);
    }
    const cursor = place + 0.4 * width;
    for (let index = 1; index <= 30; index += 1) {
      const span = width * 1.1 ** index;
      expect(step(cursor - 0.4 * span, span)).toBe(false);
    }
  });

  it('draws at once when only a strip of the new place is missing', () => {
    const jump = drawnAt(2_812_800);

    expect(jump.holds(at(4_252_800), 0.02, 0)).toBe(false);
  });

  it('draws what it has once the samples are late', () => {
    const jump = drawnAt(2_812_800);

    expect(jump.holds(at(4_252_800), 1, 0)).toBe(true);
    expect(jump.holds(at(4_252_800), 1, viewJumpWaitMs - 1)).toBe(true);
    expect(jump.holds(at(4_252_800), 1, viewJumpWaitMs)).toBe(false);
  });

  it('draws at once when nothing was drawn before', () => {
    const jump = createViewJump();

    expect(jump.holds(at(0), 1, 0)).toBe(false);
    expect(jump.holds(at(4_252_800), 1, 16)).toBe(false);
    jump.drawn();
    jump.forget();
    expect(jump.holds(at(0), 1, 33)).toBe(false);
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
      takeId: 'sung',
      songStartFrame: 96_000,
      tempo: 1,
      transpose: 0,
      octave: 0,
      gainDb: 0,
      frameCount: 96_000,
      pageStarts: [0, 48_000],
    };
    const source = createRecordingSource();
    source.setTakes({ takes: [take] });
    source.prepare(undefined, 0);
    const span = { from: 120_000, to: 168_000 };

    expect(source.missingFrames(span)).toBe(48_000);
    source.put(take.key, 0, new Float32Array(48_000));
    expect(source.missingFrames(span)).toBe(24_000);
    source.put(take.key, 1, new Float32Array(48_000));
    expect(source.missingFrames(span)).toBe(0);
    expect(source.missingFrames({ from: 0, to: 90_000 })).toBe(0);
  });
});
