import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { initSync } from '@musetric/dsp/capture';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { type TakeSource } from '../../project/takeTracks.worker.js';
import { createTakeVoices } from '../takeVoices.worker.js';

const sampleRate = 10_000;
const pageFrames = 2 * sampleRate;

const tone = (frameCount: number, amplitude: number) =>
  Float32Array.from(
    { length: frameCount },
    (_, frame) =>
      amplitude * Math.sin((2 * Math.PI * 1000 * frame) / sampleRate),
  );

type SungOptions = Partial<Pick<TakeSource, 'takeId' | 'gainDb' | 'read'>> & {
  amplitude?: number;
};

const createSource = (key: string, options: SungOptions = {}): TakeSource => {
  const { amplitude = 0.1, ...patch } = options;
  const read = vi.fn<TakeSource['read']>(async (index) =>
    Promise.resolve({
      index,
      startFrame: index * pageFrames,
      frameCount: pageFrames,
      samples: tone(pageFrames, amplitude),
    }),
  );
  return {
    key,
    takeId: key,
    songStartFrame: 0,
    movedFrames: 0,
    tempo: 1,
    transpose: 0,
    octave: 0,
    gainDb: 0,
    correctionDb: 0,
    frameCount: 2 * pageFrames,
    pageStarts: [0, pageFrames],
    read,
    ...patch,
  };
};

const openVoices = () => {
  const onHeard = vi.fn();
  const live: number[] = [];
  const voices = createTakeVoices({
    sampleRate,
    onLiveHeard: (ownDb) => {
      live.push(ownDb);
    },
  });
  const opened = new AbortController();
  const follow = (sources: TakeSource[], signal = opened.signal) => {
    voices.follow({ sources, signal, onHeard });
  };
  const hear = async (sources: TakeSource[]) => {
    const before = onHeard.mock.calls.length;
    follow(sources);
    await vi.waitFor(() => {
      expect(onHeard).toHaveBeenCalledTimes(before + 1);
    });
  };
  return { voices, onHeard, live, hear, follow, opened };
};

beforeAll(() => {
  initSync({
    module: readFileSync(
      createRequire(import.meta.url).resolve('@musetric/dsp/capture.wasm'),
    ),
  });
});

describe('the voices of the takes', () => {
  it('are known by take, each at the gain it is played with', async () => {
    const { voices, hear, follow } = openVoices();
    const loud = createSource('loud');
    const far = createSource('far', { amplitude: 0.01 });
    follow([loud, far]);
    expect(voices.arePending()).toBe(true);
    expect(voices.voiceDbOf(loud)).toBeUndefined();

    await hear([loud, far, createSource('third')]);

    expect(voices.arePending()).toBe(false);
    const loudDb = voices.voiceDbOf(loud) ?? NaN;
    expect(loudDb - (voices.voiceDbOf(far) ?? NaN)).toBeCloseTo(20, 1);
    expect(voices.voiceDbOf({ ...loud, gainDb: 6 })).toBeCloseTo(loudDb + 6);
  });

  it('are read once, until the sound of a take is another', async () => {
    const { voices, onHeard, hear, follow } = openVoices();
    const take = createSource('sung', { takeId: 'take' });
    await hear([take]);
    follow([{ ...take, gainDb: 3, songStartFrame: 50 }]);
    expect(voices.arePending()).toBe(false);
    expect(take.read).toHaveBeenCalledTimes(2);
    expect(onHeard).toHaveBeenCalledTimes(1);

    const cleaned = createSource('cleaned', {
      takeId: 'take',
      amplitude: 0.05,
    });
    const before = voices.voiceDbOf(take) ?? NaN;
    follow([cleaned]);
    expect(voices.arePending()).toBe(false);
    expect(voices.voiceDbOf(cleaned)).toBe(before);
    await vi.waitFor(() => {
      expect(onHeard).toHaveBeenCalledTimes(2);
    });
    expect(before - (voices.voiceDbOf(cleaned) ?? NaN)).toBeCloseTo(6, 1);
  });

  it('are read on when the takes change meanwhile', async () => {
    const { voices, onHeard, follow } = openVoices();
    const first = createSource('first');
    const second = createSource('second');
    follow([first, second]);
    for (let change = 0; change < 5; change += 1) {
      follow([{ ...first, gainDb: change }, second]);
      await Promise.resolve();
    }
    await vi.waitFor(() => {
      expect(onHeard).toHaveBeenCalledTimes(1);
    });
    expect(voices.arePending()).toBe(false);
    expect(first.read).toHaveBeenCalledTimes(2);
    expect(second.read).toHaveBeenCalledTimes(2);
  });

  it('are read again when the song is left and opened once more', async () => {
    const { voices, onHeard, follow, opened } = openVoices();
    const take = createSource('sung');
    follow([take]);
    opened.abort();
    follow([take], new AbortController().signal);
    await vi.waitFor(() => {
      expect(onHeard).toHaveBeenCalledTimes(1);
    });
    expect(voices.arePending()).toBe(false);
    expect(voices.voiceDbOf(take)).toBeDefined();
  });

  it('hear the pages in order, though four are read at once', async () => {
    const { voices, follow, onHeard } = openVoices();
    const amplitudes = [0.2, 0.001, 0.05, 0.1, 0.02, 0.15];
    const pageStarts = amplitudes.map((_, index) => index * pageFrames);
    const frameCount = amplitudes.length * pageFrames;
    let reading = 0;
    let most = 0;
    const read = async (index: number, delay: number) => {
      reading += 1;
      most = Math.max(most, reading);
      await new Promise((resolve) => {
        setTimeout(resolve, delay);
      });
      reading -= 1;
      const samples = tone(pageFrames, amplitudes[index]);
      const startFrame = pageStarts[index];
      return { index, startFrame, frameCount: pageFrames, samples };
    };
    const inOrder = createSource('in order', {
      read: async (index) => read(index, 0),
    });
    const late = createSource('late', {
      read: async (index) => read(index, 20 - 4 * (index % 4)),
    });
    follow([
      { ...inOrder, pageStarts, frameCount },
      { ...late, pageStarts, frameCount },
    ]);
    await vi.waitFor(() => {
      expect(onHeard).toHaveBeenCalledTimes(1);
    });
    expect(most).toBe(4);
    expect(voices.voiceDbOf(late)).toBeDefined();
    expect(voices.voiceDbOf(late)).toBe(voices.voiceDbOf(inOrder));
  });

  it('do not hold back the rest when a take cannot be read', async () => {
    const report = vi.spyOn(console, 'error').mockReturnValue(undefined);
    const { voices, hear } = openVoices();
    const gone = createSource('gone', {
      read: async () => Promise.reject(new Error('gone')),
    });
    const sung = createSource('sung');
    await hear([gone, sung]);
    expect(voices.arePending()).toBe(false);
    expect(voices.voiceDbOf(gone)).toBeUndefined();
    expect(voices.voiceDbOf(sung)).toBeDefined();
    expect(report).toHaveBeenCalledOnce();
    report.mockRestore();
  });

  it('are followed while a take is sung, through its every run', () => {
    const { voices, live } = openVoices();
    const take = {
      takeId: 'take',
      tempo: 1,
      transpose: 0,
      octave: 0,
      gainDb: 6,
    };
    const sing = (startFrame: number, seconds: number, amplitude: number) => {
      for (let part = 0; part < seconds * 10; part += 1) {
        const samples = tone(sampleRate / 10, amplitude);
        const offset = part * samples.length;
        voices.hearLive({ startFrame, offset, samples }, take);
      }
    };
    sing(0, 3, 0.1);
    expect(live).toHaveLength(3);
    expect(voices.voiceDbOf(take)).toBeCloseTo(live[2] + 6);
    sing(90_000, 2, 0.001);
    expect(live).toHaveLength(5);
    expect(live[4]).toBeCloseTo(live[2], 0);
    expect(voices.voiceDbOf({ takeId: 'another', gainDb: 0 })).toBeUndefined();
  });
});
