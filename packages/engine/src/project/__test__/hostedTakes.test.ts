import { describe, expect, it } from 'vitest';
import { type LiveTakeChunk } from '../../player/protocol.cross.js';
import { createHostedTakes, type HostedTakes } from '../hostedTakes.worker.js';
import { readLivePacket } from '../recordingStream.worker.js';
import { type HeldTake } from '../takePages.worker.js';

const start = {
  takeId: 'a take',
  projectId: 1,
  sampleRate: 1000,
  tempo: 0.5,
  transpose: 3,
  octave: -1,
  gainDb: 0,
};

const packet = (
  takeId: string,
  startFrame: number,
  offset: number,
  samples: number[],
): ArrayBuffer => {
  const id = new TextEncoder().encode(takeId);
  const paddedIdLength = Math.ceil(id.length / 4) * 4;
  const bytes = new ArrayBuffer(16 + paddedIdLength + 4 * samples.length);
  new Uint32Array(bytes, 0, 4).set([
    startFrame,
    offset,
    samples.length,
    id.length,
  ]);
  new Uint8Array(bytes, 16).set(id);
  new Float32Array(bytes, 16 + paddedIdLength).set(samples);
  return bytes;
};

const receive = (
  takes: HostedTakes,
  ...sung: Parameters<typeof packet>
): void => {
  const { takeId, chunk } = readLivePacket(packet(...sung));
  takes.receive(takeId, chunk);
};

const createStage = () => {
  const shown: { chunk: LiveTakeChunk; take: HeldTake }[] = [];
  const takes = createHostedTakes({
    patchLiveTake: (chunk, take) => {
      shown.push({ chunk, take });
    },
  });
  return { shown, takes };
};

describe('a take the host shows while it is sung', () => {
  it('lies where it was sung, with every sample', () => {
    const { shown, takes } = createStage();
    takes.follow(start);
    receive(takes, 'a take', 200, 0, [0.25, -0.5]);
    receive(takes, 'a take', 200, 2, [0.75]);
    expect(shown.map((sent) => sent.chunk.offset)).toEqual([0, 2]);
    const [, { take, chunk }] = shown;
    expect([...chunk.samples]).toEqual([0.75]);
    expect(take).toMatchObject({
      takeId: 'a take',
      tempo: 0.5,
      transpose: 3,
      octave: -1,
      gainDb: 0,
    });
    expect(take.runs).toHaveLength(1);
    expect(take.runs[0]).toMatchObject({ startFrame: 200, frameCount: 3 });
  });

  it('is shown only to the page that sings it', () => {
    const { shown, takes } = createStage();
    receive(takes, 'a take', 0, 0, [0.5]);
    takes.follow(start);
    receive(takes, 'another', 0, 0, [0.5]);
    takes.clear();
    receive(takes, 'a take', 0, 0, [0.5]);
    expect(shown).toEqual([]);
  });

  it('refuses a packet shorter than it says', () => {
    const whole = packet('a take', 0, 0, [0.5, 0.5]);
    expect(() => {
      readLivePacket(whole.slice(0, 20));
    }).toThrow('invalid byte length');
  });
});
