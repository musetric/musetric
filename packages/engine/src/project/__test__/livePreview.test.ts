import {
  createHeldPlayheadValue,
  type PlayheadValue,
} from '@musetric/transport';
import { describe, expect, it } from 'vitest';
import {
  createLivePreview,
  type LivePreviewTake,
} from '../livePreview.worker.js';

const chunkFrames = 128;
const sampleRate = 48_000;

const take: LivePreviewTake = {
  key: 'live',
  songStartFrame: 0,
  tempo: 1,
  frameCount: 48_000,
};

type Heard = {
  held?: boolean;
  revision?: number;
};

type Written = {
  offset: number;
  frameCount: number;
};

const openLiveTake = () => {
  let heard: PlayheadValue = createHeldPlayheadValue(0, 1);
  const writes: Written[] = [];
  const preview = createLivePreview({
    convert: (chunk) => chunk,
    playhead: {
      read: () => heard,
      readFrameIndexAt: () => heard.frameIndex,
    },
    write: (offset, samples) => {
      writes.push({ offset, frameCount: samples.length });
    },
  });
  preview.show(take);
  const sing = (songFrame: number, options: Heard = {}) => {
    heard = {
      ...createHeldPlayheadValue(songFrame, options.revision ?? 1),
      rate: options.held ? 0 : 1,
    };
    writes.length = 0;
    preview.capture({
      capturedAt: 0,
      sampleRate,
      samples: new Float32Array(chunkFrames).fill(0.5),
    });
    return writes.at(0);
  };
  return { preview, sing, writes };
};

const drawnTo = (written: Written | undefined) =>
  written && written.offset + written.frameCount;

describe('the live preview of a take', () => {
  it('passes on what the take placed, where it placed it', () => {
    const { preview, writes } = openLiveTake();
    preview.place(4_800, new Float32Array(chunkFrames));
    expect(writes).toEqual([{ offset: 4_800, frameCount: chunkFrames }]);
  });

  it('draws the voice where the song plays', () => {
    const { sing } = openLiveTake();
    expect(drawnTo(sing(0))).toBe(chunkFrames);
    expect(drawnTo(sing(chunkFrames))).toBe(2 * chunkFrames);
  });

  it('draws on where the song frame wavers within a take', () => {
    const { sing } = openLiveTake();
    sing(0);
    const wavered = 3 * chunkFrames;
    expect(drawnTo(sing(wavered))).toBe(wavered + chunkFrames);
  });

  it('draws nothing while a press holds the song', () => {
    const { sing } = openLiveTake();
    sing(0);
    const pressed = chunkFrames;
    for (let chunk = 0; chunk < 4; chunk += 1) {
      expect(sing(pressed, { held: true })).toBeUndefined();
    }
  });

  it('draws nothing past the press until the take covers it', () => {
    const { preview, sing } = openLiveTake();
    sing(0);
    const pressed = chunkFrames;
    sing(pressed, { held: true });
    expect(sing(pressed)).toBeUndefined();
    expect(sing(pressed + chunkFrames)).toBeUndefined();
    preview.place(0, new Float32Array(pressed + chunkFrames));
    const later = pressed + 3 * chunkFrames;
    expect(drawnTo(sing(later))).toBe(later + chunkFrames);
  });

  it('draws nothing past a seek until the take covers it', () => {
    const { preview, sing } = openLiveTake();
    sing(0);
    const sought = 4_800;
    expect(sing(sought, { revision: 2 })).toBeUndefined();
    preview.place(0, new Float32Array(chunkFrames));
    const later = sought + chunkFrames;
    expect(drawnTo(sing(later, { revision: 2 }))).toBe(later + chunkFrames);
  });

  it('never draws over what the take placed', () => {
    const { preview, sing } = openLiveTake();
    preview.place(0, new Float32Array(chunkFrames + chunkFrames / 2));
    expect(sing(chunkFrames)).toEqual({
      offset: chunkFrames + chunkFrames / 2,
      frameCount: chunkFrames / 2,
    });
  });

  it('keeps what the take placed where the capture clock jumps back', () => {
    const { preview, sing } = openLiveTake();
    sing(0);
    const placed = 4 * chunkFrames;
    preview.place(0, new Float32Array(placed));
    expect(sing(chunkFrames)).toBeUndefined();
    expect(sing(placed - chunkFrames)).toBeUndefined();
    expect(sing(placed)).toEqual({ offset: placed, frameCount: chunkFrames });
  });

  it('starts anew for each run of the take', () => {
    const { preview, sing } = openLiveTake();
    sing(0);
    sing(chunkFrames, { held: true });
    preview.show({ ...take, key: 'next', songStartFrame: chunkFrames });
    expect(drawnTo(sing(2 * chunkFrames))).toBe(2 * chunkFrames);
  });
});
