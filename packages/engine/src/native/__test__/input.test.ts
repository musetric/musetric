import { PlayerCommandKind } from '@musetric/dsp/stretch';
import { describe, expect, it, vi } from 'vitest';
import { type EngineMicrophone } from '../../audioSession/engineAudioSession.js';
import { type TakeStart } from '../../player/input.js';
import { type EngineProject } from '../../project/index.js';
import {
  type HostedLoopTryEnd,
  type HostedLoopTryStart,
  type HostedTakeEnd,
} from '../../project/protocol.cross.js';
import { type NativeBridge, type NativeEvent } from '../bridge.js';
import { createNativeInput } from '../input.js';

// eslint-disable-next-line @typescript-eslint/consistent-type-assertions
const fake = <Type>(value: object): Type => value as Type;

const take: TakeStart = {
  takeId: 'first',
  projectId: 5,
  recordingId: 7,
  sampleRate: 48_000,
  frameCount: 480_000,
  frameIndex: 24_000,
  revision: 3,
  latencyFrameCount: 4_800,
  inputLatencyFrameCount: 3_360,
  tempo: 0.75,
  transpose: -2,
  octave: 1,
  gainDb: 12,
  pass: false,
};

const end = (takeId: string): HostedTakeEnd => ({
  takeId,
  kept: 'recording',
  lostSeconds: 0.25,
});

const createTries = (refusal?: Error) => {
  const listeners = new Set<(event: NativeEvent) => void>();
  const followed: HostedLoopTryStart[] = [];
  const started: Parameters<NativeBridge['startLoopTry']>[] = [];
  const ended: HostedLoopTryEnd[] = [];
  const kept: string[][] = [];
  const held = new Map([['first', new Float32Array([0.25, -0.5])]]);
  const played = new Float32Array([0.5, 0.25, -0.25, -0.5]);
  const input = createNativeInput(
    fake<NativeBridge>({
      listen: (listener: (event: NativeEvent) => void) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      startLoopTry: async (
        ...request: Parameters<NativeBridge['startLoopTry']>
      ): Promise<void> => {
        started.push(request);
        return refusal ? Promise.reject(refusal) : Promise.resolve();
      },
      cleanLoopTry: async (takeId: string) => {
        held.set(takeId, new Float32Array([0.125, -0.25]));
        return Promise.resolve();
      },
      readLoopTry: async (takeId: string) => {
        const samples = held.get(takeId);
        return samples
          ? Promise.resolve(samples)
          : Promise.reject(new Error('no such try'));
      },
      takeLoopTrySong: async () => Promise.resolve(played),
      keepLoopTries: async (takeIds: string[]) => {
        kept.push(takeIds);
        return Promise.resolve();
      },
    }),
  );
  const targets = {
    project: fake<EngineProject>({
      followHostedLoopTry: (start: HostedLoopTryStart) => {
        followed.push(start);
      },
      endHostedLoopTry: (loopTry: HostedLoopTryEnd) => {
        ended.push(loopTry);
      },
    }),
    playback: {
      startRecording: () => undefined,
      flushRecording: async () => Promise.resolve(1),
    },
    microphone: fake<EngineMicrophone>({}),
  };
  return {
    input,
    start: async (takeId: string, withoutSong = false) =>
      input.startTake(
        { ...take, takeId, recordingId: undefined, pass: true, withoutSong },
        targets,
      ),
    post: (event: NativeEvent) => {
      for (const listener of listeners) {
        listener(event);
      }
    },
    held,
    played,
    followed,
    started,
    ended,
    kept,
    listening: () => listeners.size,
  };
};

const tryEnd = { type: 'loopTryEnded', lostSeconds: 0.5 } as const;

const createStage = (refusal?: Error) => {
  const listeners = new Set<(event: NativeEvent) => void>();
  const steps: string[] = [];
  const started: Parameters<NativeBridge['startTake']>[] = [];
  const ended: HostedTakeEnd[] = [];
  const input = createNativeInput(
    fake<NativeBridge>({
      listen: (listener: (event: NativeEvent) => void) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      startTake: async (
        ...request: Parameters<NativeBridge['startTake']>
      ): Promise<void> => {
        steps.push('started');
        started.push(request);
        return refusal ? Promise.reject(refusal) : Promise.resolve();
      },
    }),
  );
  const targets = {
    project: fake<EngineProject>({
      followHostedTake: () => {
        steps.push('followed');
      },
      endHostedTake: (hosted: HostedTakeEnd) => {
        ended.push(hosted);
      },
    }),
    playback: {
      startRecording: () => undefined,
      flushRecording: async () => {
        steps.push('flushed');
        return Promise.resolve(1);
      },
    },
    microphone: fake<EngineMicrophone>({}),
  };
  return {
    start: async (changes: Partial<TakeStart> = {}) =>
      input.startTake({ ...take, ...changes }, targets),
    post: (hosted: HostedTakeEnd) => {
      for (const listener of listeners) {
        listener({ type: 'takeEnded', ...hosted });
      }
    },
    steps,
    started,
    ended,
    listening: () => listeners.size,
  };
};

describe('a take through the native engine', () => {
  it('reports readiness only when the native input accepts its initial gain', async () => {
    const accepted = Promise.withResolvers<void>();
    const setInputGain = vi.fn(async () => accepted.promise);
    const input = createNativeInput(fake<NativeBridge>({ setInputGain }));
    const connected = input.connect(fake<EngineMicrophone>({}), 2.4);
    let ready = false;
    void connected.ready.then(() => {
      ready = true;
    });
    await Promise.resolve();
    expect(setInputGain).toHaveBeenCalledWith(2.4);
    expect(ready).toBe(false);
    accepted.resolve();
    await connected.ready;
    expect(ready).toBe(true);
  });

  it('reports a rejected native gain instead of claiming the input is ready', async () => {
    const setInputGain = vi.fn(async () =>
      Promise.reject(new Error('gain refused')),
    );
    const input = createNativeInput(fake<NativeBridge>({ setInputGain }));
    const connected = input.connect(fake<EngineMicrophone>({}), 2.4);
    await expect(connected.ready).rejects.toThrow('gain refused');
  });
  it('is followed before it starts and ends with what the host kept', async () => {
    const stage = createStage();
    const finish = await stage.start();
    expect(stage.steps).toEqual(['followed', 'started']);
    const [[words, hosted]] = stage.started;
    expect(words[0]).toBe(PlayerCommandKind.StartRecording);
    expect(words).toContain(take.latencyFrameCount);
    expect(hosted).toEqual({
      takeId: 'first',
      projectId: 5,
      recordingId: 7,
      sampleRate: 48_000,
      frameCount: 480_000,
      tempo: 0.75,
      transpose: -2,
      octave: 1,
      gainDb: 12,
    });

    let finished = false;
    const finishing = finish().then(() => {
      finished = true;
    });
    stage.post(end('another'));
    await new Promise((done) => {
      setTimeout(done, 10);
    });
    expect(stage.steps).toContain('flushed');
    expect(finished).toBe(false);
    expect(stage.ended).toEqual([]);
    stage.post(end('first'));
    await finishing;
    expect(stage.ended).toMatchObject([end('first')]);
    expect(stage.listening()).toBe(0);
  });

  it('finishes at once when the engine ended it before', async () => {
    const stage = createStage();
    const finish = await stage.start();
    stage.post(end('first'));
    await finish();
    expect(stage.ended).toHaveLength(1);
  });

  it('keeps nothing when the engine refuses it', async () => {
    const stage = createStage(new Error('no microphone is open'));
    await expect(stage.start()).rejects.toThrow('no microphone is open');
    expect(stage.ended).toEqual([
      { takeId: 'first', kept: 'nothing', lostSeconds: 0 },
    ]);
    expect(stage.listening()).toBe(0);
  });
});

describe('a try of a loop through the native engine', () => {
  it('ends with the sound the engine holds', async () => {
    const tries = createTries();
    const finish = await tries.start('first');
    const { projectId, tempo, transpose, octave, gainDb } = take;
    expect(tries.followed).toEqual([
      { takeId: 'first', projectId, tempo, transpose, octave, gainDb },
    ]);
    const [[words, ...place]] = tries.started;
    expect(words[0]).toBe(PlayerCommandKind.StartRecording);
    expect(words.at(-1)).toBe(1);
    expect(place).toEqual([projectId, 'first']);

    const finishing = finish();
    tries.post({ ...tryEnd, takeId: 'another', startFrame: 1 });
    tries.post({ ...tryEnd, takeId: 'first', startFrame: 4_800 });
    await finishing;
    expect(tries.ended).toEqual([
      {
        takeId: 'first',
        sung: {
          startFrame: 4_800,
          samples: tries.held.get('first'),
          played: tries.played,
        },
        lostSeconds: 0.5,
      },
    ]);
    expect(tries.listening()).toBe(0);
  });

  it('reads the voice alone when the song is to be taken out', async () => {
    const tries = createTries();
    const finish = await tries.start('first', true);
    tries.post({ ...tryEnd, takeId: 'first', startFrame: 4_800 });
    await finish();
    const samples = new Float32Array([0.125, -0.25]);
    expect(tries.ended).toMatchObject([{ sung: { samples } }]);
  });

  it('ends without a sound when nothing was sung or the engine lost it', async () => {
    const tries = createTries();
    const finishes = [await tries.start('first'), await tries.start('lost')];
    tries.post({ ...tryEnd, takeId: 'first', refusal: 'microphone' });
    tries.post({ ...tryEnd, takeId: 'lost', startFrame: 0 });
    await Promise.all(finishes.map(async (finish) => finish()));
    expect(tries.ended).toEqual([
      { takeId: 'first', refusal: 'microphone', lostSeconds: 0.5 },
      { takeId: 'lost', lostSeconds: 0.5 },
    ]);
  });
});
