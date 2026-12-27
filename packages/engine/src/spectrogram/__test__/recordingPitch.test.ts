import { type PitchTracker } from '@musetric/spectrogram';
import { describe, expect, it } from 'vitest';
import { type HeardPiece } from '../../places/phrases.es.js';
import { type SpectrogramTake } from '../protocol.cross.js';
import { createRecordingPitch } from '../recordingPitch.worker.js';
import { type TakePagesRequest } from '../recordingSource.worker.js';

const sampleRate = 48_000;
const hopFrames = 240;
const songFrames = 60 * sampleRate;
const concertFrequency = 440;

const createTake = (
  key: string,
  start: number,
  seconds: number,
  patch: Partial<SpectrogramTake> = {},
): SpectrogramTake => ({
  key,
  takeId: key,
  songStartFrame: start * sampleRate,
  tempo: 1,
  transpose: 0,
  octave: 0,
  gainDb: 0,
  frameCount: seconds * sampleRate,
  pageStarts: Array.from({ length: seconds }, (_, page) => page * sampleRate),
  ...patch,
});

const openReader = () => {
  const requests: TakePagesRequest[] = [];
  let trackedSeconds = 0;
  let told: HeardPiece[] | undefined = undefined;
  const tracker: PitchTracker = {
    track: async (source, frames) => {
      if (source instanceof Float32Array) {
        throw new Error('The recording is read by its pages');
      }
      trackedSeconds += (frames.frameCount * hopFrames) / sampleRate;
      const values = new Float32Array(frames.frameCount);
      values.forEach((_, index) => {
        const frame = (frames.firstFrame + index) * hopFrames;
        source.forEachRun(source.position(frame), 1, (samples, start) => {
          values[index] = samples?.[start] ?? 0;
        });
      });
      return Promise.resolve({
        hopSeconds: hopFrames / sampleRate,
        firstFrame: frames.firstFrame,
        values,
        confidence: values,
      });
    },
    dispose: () => undefined,
  };
  const pitch = createRecordingPitch({
    createTracker: () => tracker,
    requestPages: (request) => {
      requests.push(request);
    },
    setPieces: (message) => {
      told = message.pieces;
    },
  });
  const answerPages = (frequencyOf: (key: string) => number | undefined) => {
    for (const { key, indices, requestId } of requests.splice(0)) {
      const frequency = frequencyOf(key);
      for (const index of indices) {
        if (frequency === undefined) {
          pitch.fail(key, index, requestId);
        } else {
          const samples = new Float32Array(sampleRate).fill(frequency);
          pitch.put(key, index, samples, requestId);
        }
      }
    }
  };
  const read = async (
    frequencyOf: (key: string) => number | undefined = () => concertFrequency,
  ) => {
    trackedSeconds = 0;
    const answering = setInterval(() => {
      answerPages(frequencyOf);
    }, 0);
    return pitch.read(songFrames).finally(() => {
      clearInterval(answering);
    });
  };
  return {
    pitch,
    read,
    countTracked: () => trackedSeconds,
    pieces: () => told,
  };
};

const at = (line: Float32Array | undefined, seconds: number) =>
  Math.round(line?.[Math.round(seconds * 100)] ?? NaN);

describe('the pitch of a recording', () => {
  it('lies along the song in the key the song had', async () => {
    const { pitch, read } = openReader();
    pitch.setTakes({
      takes: [
        createTake('slow', 10, 5, { tempo: 0.5 }),
        createTake('raised', 20, 5, { transpose: 2, octave: -1 }),
      ],
    });

    const line = await read();

    expect(line).toHaveLength(6000);
    expect([9, 11, 13, 19, 22, 26].map((second) => at(line, second))).toEqual([
      0, 6900, 0, 0, 7900, 0,
    ]);
  });

  it('is tracked again only where the recording has changed', async () => {
    const { pitch, read, countTracked } = openReader();
    const first = createTake('first', 0, 60);
    pitch.setTakes({ takes: [first] });
    await read();
    expect(countTracked()).toBeCloseTo(60, 1);

    pitch.setTakes({ takes: [first, createTake('again', 20, 3)] });
    const line = await read((key) =>
      key === 'again' ? 2 * concertFrequency : concertFrequency,
    );

    expect([19, 21, 24].map((second) => at(line, second))).toEqual([
      6900, 8100, 6900,
    ]);
    expect(countTracked()).toBeLessThan(6);

    pitch.setTakes({ takes: [] });
    expect((await read())?.every((cents) => cents === 0)).toBe(true);
    expect(countTracked()).toBe(0);
  });

  it('is given whole to each of those who ask at once', async () => {
    const { pitch, read, countTracked } = openReader();
    pitch.setTakes({ takes: [createTake('first', 0, 5)] });
    const [first, second] = await Promise.all([read(), read()]);

    expect(at(first, 2)).toBe(6900);
    expect(second).toEqual(first);
    expect(second?.buffer).not.toBe(first?.buffer);
    expect(countTracked()).toBeLessThan(6);
  });

  it('is not given when the recording changes meanwhile', async () => {
    const { pitch, read } = openReader();
    pitch.setTakes({ takes: [createTake('first', 0, 5)] });
    const interrupted = pitch.read(songFrames);
    pitch.setTakes({ takes: [createTake('second', 0, 5)] });

    expect(await interrupted).toBeUndefined();
    expect(at(await read(), 2)).toBe(6900);
  });

  it('is not given when a page cannot be read, and is once it can', async () => {
    const { pitch, read } = openReader();
    pitch.setTakes({ takes: [createTake('first', 0, 5)] });

    expect(await read(() => undefined)).toBeUndefined();
    pitch.setTakes({ takes: [createTake('second', 0, 5)] });
    expect(at(await read(), 2)).toBe(6900);
  });

  it('waits for the voices of the takes and follows them', async () => {
    const { pitch, read, countTracked, pieces } = openReader();
    const take = createTake('first', 0, 5);
    pitch.setTakes({ takes: [take], voicesPending: true });
    expect(pieces()).toBeUndefined();
    expect(await read()).toBeUndefined();

    pitch.setTakes({ takes: [{ ...take, voiceDb: -30 }] });
    expect(pieces()).toHaveLength(1);
    expect(at(await read(), 2)).toBe(6900);

    pitch.setTakes({ takes: [{ ...take, voiceDb: -20 }] });
    await read();
    expect(countTracked()).toBeGreaterThan(4);
  });

  it('is not read while a take is recorded', async () => {
    const { pitch, read } = openReader();
    pitch.setTakes({ takes: [createTake('live', 0, 5)], live: 'live' });

    expect(await read()).toBeUndefined();
  });
});
