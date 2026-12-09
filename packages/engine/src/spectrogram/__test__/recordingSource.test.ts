import { describe, expect, it } from 'vitest';
import { type SpectrogramTake } from '../protocol.cross.js';
import {
  createRecordingSource,
  type RecordingSource,
  type SongRange,
  taperFrames,
} from '../recordingSource.worker.js';

const chunkFrames = 128;

const take: SpectrogramTake = {
  key: 'live',
  songStartFrame: 0,
  tempo: 1,
  transpose: 0,
  octave: 0,
  frameCount: 48_000,
  pageStarts: [0],
};

const openLiveTake = () => {
  const source = createRecordingSource();
  source.setTakes({ takes: [take], live: take.key });
  return source;
};

type Heard = {
  held?: boolean;
  revision?: number;
};

const sing = (songFrame: number, heard: Heard = {}) => ({
  songFrame,
  revision: heard.revision ?? 1,
  held: heard.held ?? false,
  samples: new Float32Array(chunkFrames).fill(0.5),
});

const drawnTo = (range: SongRange | undefined) =>
  range && range.frameIndex + range.frameCount - 1;

const readDrawn = (source: RecordingSource, songLength: number) => {
  source.prepare(undefined);
  const drawn = new Float32Array(songLength);
  source
    .get(songLength)
    ?.forEachRun(0, songLength, (samples, samplesStart, offset, count) => {
      if (samples) {
        drawn.set(samples.subarray(samplesStart, samplesStart + count), offset);
      }
    });
  return drawn;
};

describe('the live preview of a take', () => {
  it('draws the voice where the song plays', () => {
    const source = openLiveTake();
    expect(drawnTo(source.previewLiveTake(sing(0)))).toBe(chunkFrames);
    expect(drawnTo(source.previewLiveTake(sing(chunkFrames)))).toBe(
      2 * chunkFrames,
    );
  });

  it('draws on where the song frame wavers within a take', () => {
    const source = openLiveTake();
    source.previewLiveTake(sing(0));
    const wavered = 3 * chunkFrames;
    expect(drawnTo(source.previewLiveTake(sing(wavered)))).toBe(
      wavered + chunkFrames,
    );
  });

  it('draws nothing while a press holds the song', () => {
    const source = openLiveTake();
    source.previewLiveTake(sing(0));
    const pressed = chunkFrames;
    for (let chunk = 0; chunk < 4; chunk += 1) {
      expect(
        source.previewLiveTake(sing(pressed, { held: true })),
      ).toBeUndefined();
    }
    expect(source.liveEnd()).toBe(pressed);
  });

  it('draws nothing past the press until the take covers it', () => {
    const source = openLiveTake();
    source.previewLiveTake(sing(0));
    const pressed = chunkFrames;
    source.previewLiveTake(sing(pressed, { held: true }));
    expect(source.previewLiveTake(sing(pressed))).toBeUndefined();
    expect(source.previewLiveTake(sing(pressed + chunkFrames))).toBeUndefined();
    source.writeLiveTake(0, new Float32Array(pressed + chunkFrames));
    const later = pressed + 3 * chunkFrames;
    expect(drawnTo(source.previewLiveTake(sing(later)))).toBe(
      later + chunkFrames,
    );
  });

  it('draws nothing past a seek until the take covers it', () => {
    const source = openLiveTake();
    source.previewLiveTake(sing(0));
    const sought = 4_800;
    expect(
      source.previewLiveTake(sing(sought, { revision: 2 })),
    ).toBeUndefined();
    source.writeLiveTake(0, new Float32Array(chunkFrames));
    const later = sought + chunkFrames;
    expect(drawnTo(source.previewLiveTake(sing(later, { revision: 2 })))).toBe(
      later + chunkFrames,
    );
  });

  it('redraws the taper behind the end it moves on from', () => {
    const source = openLiveTake();
    source.previewLiveTake(sing(0));
    for (let chunk = 1; chunk < 16; chunk += 1) {
      source.previewLiveTake(sing(chunk * chunkFrames));
    }
    const end = 16 * chunkFrames;
    expect(source.previewLiveTake(sing(end))?.frameIndex).toBe(
      end - taperFrames,
    );
  });

  it('tapers the voice it draws to the live end', () => {
    const source = openLiveTake();
    for (let chunk = 0; chunk < 32; chunk += 1) {
      source.previewLiveTake(sing(chunk * chunkFrames));
    }
    const end = 32 * chunkFrames;

    const drawn = readDrawn(source, take.frameCount);

    expect(drawn[end - 1]).toBeLessThan(0.001);
    expect(drawn[end - taperFrames / 2]).toBeCloseTo(0.25, 2);
    expect(drawn[end - taperFrames - 1]).toBe(0.5);
  });
});

const rate = 48_000;
const columnStep = 64;

const transform = (real: Float64Array, imaginary: Float64Array) => {
  const size = real.length;
  for (let index = 1, swapped = 0; index < size; index += 1) {
    let bit = size >> 1;
    for (; swapped & bit; bit >>= 1) {
      swapped ^= bit;
    }
    swapped ^= bit;
    if (index < swapped) {
      [real[index], real[swapped]] = [real[swapped], real[index]];
      [imaginary[index], imaginary[swapped]] = [
        imaginary[swapped],
        imaginary[index],
      ];
    }
  }
  for (let length = 2; length <= size; length <<= 1) {
    const angle = (-2 * Math.PI) / length;
    for (let start = 0; start < size; start += length) {
      for (let step = 0; step < length / 2; step += 1) {
        const turnReal = Math.cos(angle * step);
        const turnImaginary = Math.sin(angle * step);
        const near = start + step;
        const far = near + length / 2;
        const farReal = real[far] * turnReal - imaginary[far] * turnImaginary;
        const farImaginary =
          real[far] * turnImaginary + imaginary[far] * turnReal;
        real[far] = real[near] - farReal;
        imaginary[far] = imaginary[near] - farImaginary;
        real[near] += farReal;
        imaginary[near] += farImaginary;
      }
    }
  }
};

const bands = [
  { size: 4096, to: 900 },
  { size: 2048, to: 2200 },
  { size: 1024, to: 4000 },
];

const column = (samples: Float32Array, center: number) => {
  const levels: number[] = [];
  let from = 150;
  for (const { size, to } of bands) {
    const padded = 2 * size;
    const real = new Float64Array(padded);
    const imaginary = new Float64Array(padded);
    for (let index = 0; index < size; index += 1) {
      const window = 0.54 - 0.46 * Math.cos((2 * Math.PI * index) / (size - 1));
      real[index] = (samples[center - size / 2 + index] ?? 0) * window;
    }
    transform(real, imaginary);
    for (
      let bin = Math.ceil((from * padded) / rate);
      (bin * rate) / padded < to;
      bin += 1
    ) {
      levels.push(
        10 * Math.log10(real[bin] ** 2 + imaginary[bin] ** 2 + 1e-20),
      );
    }
    from = to;
  }
  return levels;
};

const median = (values: number[]) =>
  values.toSorted((left, right) => left - right)[values.length >> 1];

const brightestLine = (samples: Float32Array, edge: number, inside: 1 | -1) => {
  const own = column(samples, edge + inside * 9600);
  let brightest = -Infinity;
  for (let center = edge - 4800; center <= edge + 4800; center += columnStep) {
    const levels = column(samples, center);
    brightest = Math.max(
      brightest,
      median(levels.map((level, bin) => level - own[bin])),
    );
  }
  return brightest;
};

const voiced = (frame: number) => {
  let sample = 0;
  for (let harmonic = 1; harmonic <= 16; harmonic += 1) {
    sample +=
      Math.sin((2 * Math.PI * 240 * harmonic * frame) / rate) / harmonic;
  }
  return 0.1 * sample;
};

describe('the drawn recording', () => {
  it('draws no line where a take meets silence', () => {
    const songLength = 96_000;
    const sung: SpectrogramTake = {
      key: 'sung',
      songStartFrame: 24_000,
      tempo: 1,
      transpose: 0,
      octave: 0,
      frameCount: 48_000,
      pageStarts: [0],
    };
    const voice = Float32Array.from({ length: sung.frameCount }, (_, frame) =>
      voiced(frame),
    );
    const source = createRecordingSource();
    source.setTakes({ takes: [sung] });
    source.put(sung.key, 0, voice);

    const drawn = readDrawn(source, songLength);
    const cut = new Float32Array(songLength);
    cut.set(voice, sung.songStartFrame);
    const end = sung.songStartFrame + sung.frameCount;

    expect(brightestLine(cut, sung.songStartFrame, 1)).toBeGreaterThan(9);
    expect(brightestLine(cut, end, -1)).toBeGreaterThan(9);
    expect(brightestLine(drawn, sung.songStartFrame, 1)).toBeLessThan(1.5);
    expect(brightestLine(drawn, end, -1)).toBeLessThan(1.5);
  });
});
