import { describe, expect, it } from 'vitest';
import { createLoopTries } from '../loopTries.worker.js';
import { type TryWave } from '../protocol.cross.js';
import { type HeldTake } from '../takePages.worker.js';

const start = {
  takeId: 'first',
  tempo: 0.5,
  transpose: 3,
  octave: -1,
  gainDb: 0,
};

const startOf = (heardLive: boolean) => ({ ...start, heardLive });

const readAll = (take: HeldTake) => ({
  ...take.runs[0],
  samples: [...take.read(0, 0, take.runs[0].frameCount)],
});

const createStage = () => {
  const live: HeldTake[] = [];
  const held: HeldTake[] = [];
  const hidden: string[] = [];
  const loudness: string[] = [];
  const waves: (TryWave | string)[] = [];
  const tries = createLoopTries({
    audio: {
      patchLiveTake: (_chunk, take) => {
        live.push(take);
      },
      showLiveTake: (take) => {
        live.push(take);
      },
      holdTake: (take) => {
        held.push(take);
      },
      hideTake: (takeId) => {
        hidden.push(takeId);
      },
      reloadRecording: async () => Promise.resolve(),
    },
    loudness: {
      begin: (take) => {
        loudness.push(`begin ${take.takeId}`);
      },
      hear: (chunk) => {
        loudness.push(`hear ${chunk.offset}`);
      },
      end: () => {
        loudness.push('end');
      },
    },
    wave: {
      draw: (wave) => {
        waves.push(wave);
      },
      hide: (tryId) => {
        waves.push(tryId);
      },
    },
  });
  const sing = (takeId: string, offset: number, samples: number[]) => {
    tries.receive(takeId, {
      startFrame: 200,
      offset,
      samples: new Float32Array(samples),
    });
  };
  return { tries, sing, live, held, hidden, loudness, waves };
};

describe('a try of a loop that the host sings into its own memory', () => {
  it('tells how loud it is only while it is sung', () => {
    const { tries, sing, loudness } = createStage();
    tries.openDraft(startOf(true));
    sing('first', 0, [0.25]);
    sing('another', 1, [1]);
    sing('first', 1, [0.5]);
    tries.settle(true);
    sing('first', 2, [0.5]);
    expect(loudness).toEqual(['begin first', 'hear 0', 'hear 1', 'end']);
  });

  it('begins to tell its loudness only when somebody reads it', () => {
    const { tries, sing, loudness } = createStage();
    tries.openDraft(startOf(false));
    sing('first', 0, [0.25]);
    tries.settle(true);
    expect(loudness).not.toContain('begin first');
  });

  it('is drawn while it is sung and then is what the host holds', () => {
    const { tries, sing, live, held } = createStage();
    tries.openDraft(startOf(true));
    sing('first', 0, [0.25]);
    sing('another', 1, [1]);
    sing('first', 2, [0.5]);
    expect(live).toHaveLength(2);
    expect(live[1]).toMatchObject(start);
    expect(readAll(live[1])).toEqual({
      startFrame: 200,
      frameCount: 3,
      shift: 0,
      samples: [0.25, 0, 0.5],
    });

    const sung = {
      startFrame: 200,
      samples: new Float32Array([0.25, 0.375, 0.5, 0.75]),
      played: new Float32Array(0),
    };
    tries.endDraft({ takeId: 'another', cut: false });
    tries.endDraft({ takeId: 'first', cut: false, sung });
    expect(tries.settle(true)).toEqual({
      id: 'first',
      startFrame: 200,
      frameCount: 4,
    });
    expect(readAll(held[0]).samples).toEqual([...sung.samples]);
  });

  it('changes its octave and gain, and is heard with them at once', () => {
    const { tries, sing, held } = createStage();
    tries.openDraft(startOf(true));
    sing('first', 0, [0.25]);
    tries.endDraft({ takeId: 'first', cut: false });
    tries.settle(true);

    expect(tries.change('another', { gainDb: 3 })).toBeUndefined();
    expect(tries.change('first', { gainDb: 3 })).toEqual({
      status: 'changed',
      before: { gainDb: 0 },
    });
    expect(held.at(-1)).toMatchObject({ ...start, gainDb: 3 });
  });

  it('changes its octave while it is sung, and keeps it after', () => {
    const { tries, sing, live, held } = createStage();
    tries.openDraft(startOf(true));
    sing('first', 0, [0.25]);

    expect(tries.change('first', { octave: 1 })).toEqual({
      status: 'changed',
      before: { octave: -1 },
    });
    expect(live.at(-1)).toMatchObject({ ...start, octave: 1 });
    sing('first', 1, [0.5]);
    expect(live.at(-1)).toMatchObject({ ...start, octave: 1 });
    tries.endDraft({ takeId: 'first', cut: false });
    tries.settle(true);
    expect(held.at(-1)).toMatchObject({ ...start, octave: 1 });
    expect(live.map((take) => readAll(take).samples)).toEqual([
      [0.25],
      [0.25],
      [0.25, 0.5],
    ]);
  });

  it('is kept when the host cut it, and not when the person did', () => {
    const { tries, sing, held } = createStage();
    tries.openDraft(startOf(true));
    sing('first', 0, [0.25]);
    tries.endDraft({ takeId: 'first', cut: true });
    expect(tries.settle(false)).toMatchObject({ id: 'first', frameCount: 1 });

    tries.openDraft({ ...startOf(true), takeId: 'second' });
    sing('second', 0, [0.25]);
    tries.endDraft({ takeId: 'second', cut: false });
    tries.endDraft({ takeId: 'first', cut: true });
    expect(tries.settle(false)).toBeUndefined();
    expect(held).toHaveLength(1);
  });

  it('gives the wave of what is heard, louder or quieter as it was written', () => {
    const { tries, sing, waves } = createStage();
    tries.openDraft({ ...startOf(true), gainDb: 20 * Math.log10(2) });
    sing(
      'first',
      0,
      Array.from({ length: 512 }, () => 0.25),
    );
    sing('first', 512, [...Array.from({ length: 112 }, () => 0.25), -0.5]);
    expect(waves).toMatchObject([
      {
        tryId: 'first',
        startFrame: 0,
        firstPoint: 0,
        peaks: Float32Array.of(0.5, 0.5),
      },
      {
        tryId: 'first',
        startFrame: 0,
        firstPoint: 0,
        peaks: Float32Array.of(0.5, 0.5, -1, -1),
      },
    ]);

    tries.endDraft({ takeId: 'first', cut: false });
    tries.settle(true);
    tries.select(undefined);
    expect(waves.at(-1)).toBe('first');
    tries.select('first');
    expect(waves.at(-1)).toMatchObject({
      firstPoint: 0,
      peaks: Float32Array.of(0.5, 0.5, -1, -1),
    });
    tries.change('first', { movedFrames: 312 });
    expect(waves.at(-1)).toMatchObject({ startFrame: 512 });
  });
});
