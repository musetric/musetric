import { describe, expect, it } from 'vitest';
import { type SpectrogramTake } from '../protocol.cross.js';
import {
  createRecordingSource,
  type RecordingSource,
  taperFrames,
} from '../recordingSource.worker.js';

const chunkFrames = 128;

const take: SpectrogramTake = {
  key: 'live',
  takeId: 'live',
  songStartFrame: 0,
  tempo: 1,
  transpose: 0,
  octave: 0,
  gainDb: 0,
  frameCount: 48_000,
  pageStarts: [0],
};

const openLiveTake = () => {
  const source = createRecordingSource();
  source.setTakes({ takes: [take], live: take.key });
  return source;
};

const sing = (offset: number) =>
  [offset, new Float32Array(chunkFrames).fill(0.5)] as const;

const readDrawn = (source: RecordingSource, songLength: number) => {
  source.prepare(undefined, 0);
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

describe('the live take', () => {
  it('redraws the taper behind the end it moves on from', () => {
    const source = openLiveTake();
    for (let chunk = 0; chunk < 16; chunk += 1) {
      source.writeLiveTake(...sing(chunk * chunkFrames));
    }
    const end = 16 * chunkFrames;
    expect(source.writeLiveTake(...sing(end))?.frameIndex).toBe(
      end - taperFrames,
    );
  });

  it('has the loudness of its voice as it is heard so far', () => {
    const source = openLiveTake();
    source.prepare(undefined, 0);
    const drawn = source.get(take.frameCount);
    expect(drawn?.voiceDbAt(1000)).toBeUndefined();
    source.setLiveVoice({ ownDb: -30 });
    expect(drawn?.voiceDbAt(1000)).toBe(-30);
    source.setTakes({ takes: [{ ...take, gainDb: 6 }], live: take.key });
    source.prepare(undefined, 0);
    expect(source.get(take.frameCount)?.voiceDbAt(1000)).toBe(-24);
    source.setTakes({ takes: [{ ...take, voiceDb: -28 }] });
    source.prepare(undefined, 0);
    expect(source.get(take.frameCount)?.voiceDbAt(1000)).toBe(-28);
  });

  it('tapers the voice it draws to the live end', () => {
    const source = openLiveTake();
    for (let chunk = 0; chunk < 32; chunk += 1) {
      source.writeLiveTake(...sing(chunk * chunkFrames));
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
      takeId: 'sung',
      songStartFrame: 24_000,
      tempo: 1,
      transpose: 0,
      octave: 0,
      gainDb: 0,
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
    const end = sung.songStartFrame + sung.frameCount;

    expect(brightestLine(drawn, sung.songStartFrame, 1)).toBeLessThan(1.5);
    expect(brightestLine(drawn, end, -1)).toBeLessThan(1.5);
  });

  const writerRise = (frame: number) => {
    if (frame >= 256) {
      return 1;
    }
    const left = 1 - (frame + 1) / 257;
    return 1 - left * left * (3 - 2 * left);
  };

  const sungRun = (songStartFrame: number, frameCount: number) =>
    Float32Array.from(
      { length: frameCount },
      (_, frame) => voiced(songStartFrame + frame) * writerRise(frame),
    );

  const liveRun = (
    key: string,
    songStartFrame: number,
    frameCount: number,
    falls = false,
  ): SpectrogramTake => ({
    key,
    takeId: key,
    songStartFrame,
    tempo: 1,
    transpose: 0,
    octave: 0,
    gainDb: 0,
    frameCount,
    pageStarts: [0],
    crossing: { rose: true, falls },
  });

  const strayFrom = (drawn: Float32Array, from: number, to: number) => {
    let stray = 0;
    for (let frame = from; frame < to; frame += 1) {
      stray = Math.max(stray, Math.abs(drawn[frame] - voiced(frame)));
    }
    return stray;
  };

  it('crosses a live take into the earlier take it lands on', () => {
    const songLength = 96_000;
    const earlier: SpectrogramTake = {
      key: 'earlier',
      takeId: 'earlier',
      songStartFrame: 0,
      tempo: 1,
      transpose: 0,
      octave: 0,
      gainDb: 0,
      frameCount: songLength,
      pageStarts: [0],
    };
    const landing = 48_000;
    const live = liveRun('live', landing, songLength - landing);
    const source = createRecordingSource();
    source.setTakes({ takes: [earlier, live], live: live.key });
    source.put(
      earlier.key,
      0,
      Float32Array.from({ length: songLength }, (_, frame) => voiced(frame)),
    );
    source.writeLiveTake(0, sungRun(landing, 9_600));

    const drawn = readDrawn(source, songLength);

    expect(strayFrom(drawn, landing - 4_800, landing + 4_800)).toBeLessThan(
      1e-5,
    );
    expect(brightestLine(drawn, landing, -1)).toBeLessThan(0.5);
  });

  it('crosses a run of a live take into the run it lands back on', () => {
    const songLength = 96_000;
    const sungEnd = 48_000;
    const landing = 24_000;
    const first = liveRun('run 0', 0, sungEnd, true);
    const second = liveRun('run 1', landing, songLength - landing);
    const source = createRecordingSource();
    source.setTakes({ takes: [first, second], live: second.key });
    source.put(first.key, 0, sungRun(0, sungEnd));
    source.writeLiveTake(0, sungRun(landing, 9_600));

    const drawn = readDrawn(source, songLength);

    expect(strayFrom(drawn, landing - 4_800, landing + 4_800)).toBeLessThan(
      1e-5,
    );
    expect(brightestLine(drawn, landing, -1)).toBeLessThan(0.5);
  });

  it('draws a run of a live take where it moved', () => {
    const songLength = 96_000;
    const landing = 48_000;
    const shift = -100;
    const source = createRecordingSource();
    const before = liveRun('live', landing, songLength - landing);
    source.setTakes({ takes: [before], live: before.key });
    source.writeLiveTake(0, sungRun(landing + shift, 9_600));
    source.prepare(undefined, 0);
    const drawnBefore = source.get(songLength);

    const moved = { ...before, songStartFrame: landing + shift };
    source.setTakes({ takes: [moved], live: moved.key });
    const drawn = readDrawn(source, songLength);

    const from = landing + shift;
    expect(source.get(songLength)).not.toBe(drawnBefore);
    expect(
      strayFrom(drawn, from + taperFrames, from + 9_600 - taperFrames),
    ).toBeLessThan(1e-5);
  });
});
