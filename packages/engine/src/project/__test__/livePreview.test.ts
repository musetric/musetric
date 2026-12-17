import {
  createHeldPlayheadValue,
  type PlayheadValue,
} from '@musetric/transport';
import { describe, expect, it } from 'vitest';
import { crossFrames, fade } from '../../player/recordingPieces.cross.js';
import {
  createLivePreview,
  type LivePreviewTake,
} from '../livePreview.worker.js';

const chunkFrames = 128;
const sampleRate = 48_000;

const take: LivePreviewTake = {
  key: 'live',
  startFrame: 0,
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
    preview.show({ ...take, key: 'next', startFrame: chunkFrames });
    expect(drawnTo(sing(2 * chunkFrames))).toBe(2 * chunkFrames);
  });
});

const toneFrequency = 220;
const toneStep = (2 * Math.PI * toneFrequency) / sampleRate;

const voiceAt = (from: number, frameCount: number) =>
  Float32Array.from({ length: frameCount }, (_, index) =>
    Math.sin(toneStep * (from + index)),
  );

const glideAt = (from: number, frameCount: number) =>
  Float32Array.from({ length: frameCount }, (_, index) => {
    const time = (from + index) / sampleRate;
    return Math.sin(2 * Math.PI * (150 * time + 1_500 * time * time));
  });

const quietestLevel = (
  samples: Float32Array,
  from: number,
  to: number,
  span: number,
) => {
  let quietest = Number.POSITIVE_INFINITY;
  for (let start = from; start + span <= to; start += span / 2) {
    let power = 0;
    for (let frame = start; frame < start + span; frame += 1) {
      power += samples[frame] * samples[frame];
    }
    quietest = Math.min(quietest, Math.sqrt(power / span));
  }
  return quietest;
};

const largestStep = (samples: Float32Array, from: number, to: number) => {
  let largest = 0;
  for (let frame = from; frame + 1 < to; frame += 1) {
    largest = Math.max(largest, Math.abs(samples[frame + 1] - samples[frame]));
  }
  return largest;
};

const largestDifference = (left: Float32Array, right: Float32Array) =>
  left.reduce(
    (largest, sample, index) =>
      Math.max(largest, Math.abs(sample - right[index])),
    0,
  );

const openDrawnTake = (late: number, voice = voiceAt) => {
  const drawn = new Float32Array(take.frameCount);
  let songFrame = 0;
  const preview = createLivePreview({
    convert: (chunk) => chunk,
    playhead: {
      read: () => ({ ...createHeldPlayheadValue(songFrame, 1), rate: 1 }),
      readFrameIndexAt: () => songFrame,
    },
    write: (offset, samples) => {
      drawn.set(samples, offset);
    },
  });
  const hear = (from: number, to: number) => {
    for (let frame = from; frame < to; frame += chunkFrames) {
      songFrame = frame;
      preview.capture({
        capturedAt: frame / (sampleRate / 1000),
        sampleRate,
        samples: voice(frame - late, chunkFrames),
      });
    }
  };
  const place = (offset: number, frameCount: number) => {
    preview.place(offset, voice(offset, frameCount));
  };
  return { preview, hear, place, drawn };
};

describe('the take in progress as it will be saved', () => {
  it('crosses the take into the preview after it, so the seam makes no click', () => {
    const halfPeriod = Math.round(sampleRate / toneFrequency / 2);
    const { preview, hear, place, drawn } = openDrawnTake(halfPeriod);
    preview.show(take);
    hear(0, 4_096);
    place(0, 1_024);
    place(1_024, 1_024);
    place(2_048, 1_024);
    hear(4_096, 4_352);

    expect(largestStep(drawn, 0, 4_096)).toBeLessThan(2 * toneStep);
    expect(drawn.subarray(0, 3_072 - crossFrames)).toEqual(
      voiceAt(0, 3_072 - crossFrames),
    );
  });

  it.each([0, 2, 3, 13, 55, 109, 160, -40, -85])(
    'draws the preview where the take lands when it came %i frames late',
    (late) => {
      const { preview, hear, place, drawn } = openDrawnTake(late, glideAt);
      preview.show(take);
      hear(0, 8_192);
      for (let offset = 0; offset < 4_096; offset += 256) {
        place(offset, 256);
      }
      hear(8_192, 8_448);

      expect(
        largestDifference(drawn.subarray(0, 8_192), glideAt(0, 8_192)),
      ).toBeLessThan(1e-6);
    },
  );

  it.each([0, 0.25, 0.5])(
    'keeps the voice as loud through the seam when the preview came %f of a period late',
    (part) => {
      const period = Math.round(sampleRate / toneFrequency);
      const { preview, hear, place, drawn } = openDrawnTake(
        Math.round(part * period),
      );
      preview.show(take);
      hear(0, 8_192);
      for (let offset = 0; offset < 4_096; offset += 256) {
        place(offset, 256);
      }

      expect(
        quietestLevel(drawn, 4_096 - 512, 4_096 + 512, period),
      ).toBeGreaterThan(Math.SQRT1_2 * 10 ** (-0.5 / 20));
    },
  );

  it('draws a run from its start once the page learns of it', () => {
    const { preview, hear, place, drawn } = openDrawnTake(0);
    hear(0, 4_096);
    preview.show(take);
    place(0, 512);

    expect(
      largestDifference(drawn.subarray(0, 4_096), voiceAt(0, 4_096)),
    ).toBeLessThan(1e-6);
  });

  it('falls to silence and rises from it where neither has drawn yet', () => {
    const { preview, hear, place, drawn } = openDrawnTake(0);
    preview.show(take);
    hear(2_048, 3_072);
    place(0, 512);

    expect(largestStep(drawn, 0, 3_072)).toBeLessThan(2 * toneStep);
    expect(drawn.subarray(512, 2_048).every((sample) => sample === 0)).toBe(
      true,
    );
  });

  it('draws a take that breaks off as it is saved, with its own fall and rise', () => {
    const { preview, hear, drawn } = openDrawnTake(0);
    preview.show(take);
    const fallen = voiceAt(0, 1_024);
    const risen = voiceAt(2_048, 1_024);
    for (let frame = 0; frame < crossFrames; frame += 1) {
      fallen[1_024 - crossFrames + frame] *= fade(frame, crossFrames);
      risen[frame] *= 1 - fade(frame, crossFrames);
    }
    hear(0, 1_024);
    preview.place(0, fallen);
    hear(2_048, 3_072);
    preview.place(2_048, risen);

    expect(drawn.subarray(0, 1_024)).toEqual(fallen);
    expect(drawn.subarray(1_024, 2_048).every((sample) => sample === 0)).toBe(
      true,
    );
    expect(drawn.subarray(2_048, 3_072)).toEqual(risen);
  });
});
