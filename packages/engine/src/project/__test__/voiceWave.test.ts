import { describe, expect, it, vi } from 'vitest';
import { type TakeSource } from '../takeTracks.worker.js';
import { voiceStepFrames } from '../voiceWave.cross.js';
import { createVoiceWaveReads } from '../voiceWave.worker.js';

const pageFrames = 3 * voiceStepFrames + 100;

type SungSoundOptions = {
  tempo?: number;
  cutFrames?: number;
};

const createSource = (
  key: string,
  startStep: number,
  loudness: number[],
  options: SungSoundOptions = {},
) => {
  const { tempo = 1, cutFrames = 0 } = options;
  const whole = Float32Array.from(
    { length: loudness.length * voiceStepFrames },
    (_, frame) => {
      const step = Math.floor(frame / voiceStepFrames);
      return frame % 2 === 0 ? loudness[step] : -loudness[step] / 2;
    },
  );
  const samples = whole.subarray(cutFrames);
  const pageStarts = Array.from(
    { length: Math.ceil(samples.length / pageFrames) },
    (_, index) => index * pageFrames,
  );
  const read = vi.fn<TakeSource['read']>(async (index) => {
    const startFrame = index * pageFrames;
    const page = samples.slice(startFrame, startFrame + pageFrames);
    return Promise.resolve({
      index,
      startFrame,
      frameCount: page.length,
      samples: page,
    });
  });
  const source: TakeSource = {
    key,
    takeId: key,
    songStartFrame: Math.round(startStep * voiceStepFrames) + cutFrames,
    movedFrames: 0,
    tempo,
    transpose: 0,
    octave: 0,
    gainDb: 0,
    correctionDb: 0,
    frameCount: samples.length,
    pageStarts,
    read,
  };
  return { source, read };
};

const openReads = () => {
  const told: number[][] = [];
  const reads = createVoiceWaveReads((message) => {
    told.push(Array.from(message.peaks, (peak) => Number(peak.toFixed(2))));
  });
  const setSources = (sources: TakeSource[]) => {
    reads.setRecording({
      sources,
      frameCount: 10 * voiceStepFrames,
      signal: new AbortController().signal,
    });
  };
  const awaitWave = async (count: number) => {
    await vi.waitFor(() => {
      expect(told).toHaveLength(count);
    });
    return told[count - 1];
  };
  return { reads, setSources, awaitWave, told };
};

describe('the wave of a recording', () => {
  it('is the loudest of each step where the song sounds it', async () => {
    const { reads, setSources, awaitWave } = openReads();
    const under = createSource('under', 1, [0.1, 0.2, 0.3, 0.4, 0.5, 0.6]);
    const slow = createSource('slow', 3, [0.7, 0.8, 0.9, 0.2], { tempo: 0.5 });
    reads.follow({ followed: true });
    setSources([under.source, slow.source]);

    expect(await awaitWave(1)).toEqual([
      0, 0.1, 0.2, 0.8, 0.9, 0.5, 0.6, 0, 0, 0,
    ]);
  });

  it('stays the same around a piece that was cut', async () => {
    const { reads, setSources, awaitWave } = openReads();
    const loudness = [0.1, 0.9, 0.2, 0.8, 0.3, 0.7];
    const whole = createSource('whole', 1.4, loudness);
    const cutFrames = Math.round(2.3 * voiceStepFrames);
    const cut = createSource('cut', 1.4, loudness, { cutFrames });
    reads.follow({ followed: true });
    setSources([whole.source]);
    const before = await awaitWave(1);
    setSources([cut.source]);
    const after = await awaitWave(2);

    expect(before.slice(4)).toEqual(after.slice(4));
    expect(after.slice(0, 4)).toEqual([0, 0, 0, 0]);
  });

  it('reads no page twice, whoever has read it', async () => {
    const { reads, setSources, awaitWave } = openReads();
    const voice = createSource('voice', 0, [0.5, 0.5, 0.5, 0.5, 0.5, 0.5]);
    setSources([voice.source]);
    await reads.hear(voice.source).read(0, new AbortController().signal);
    expect(voice.read).toHaveBeenCalledTimes(1);

    reads.follow({ followed: true });
    await awaitWave(1);
    setSources([{ ...voice.source, gainDb: -20 }]);

    expect(await awaitWave(2)).toContain(0.05);
    expect(voice.read).toHaveBeenCalledTimes(2);
  });

  it('is not read while nobody looks at it', async () => {
    const { setSources, told } = openReads();
    const voice = createSource('voice', 0, [0.5]);
    setSources([voice.source]);
    await Promise.resolve();

    expect(voice.read).not.toHaveBeenCalled();
    expect(told).toHaveLength(0);
  });
});
