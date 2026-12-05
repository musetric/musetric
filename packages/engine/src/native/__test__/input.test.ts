import { PlayerCommandKind } from '@musetric/dsp/stretch';
import { describe, expect, it } from 'vitest';
import { type TakeStart } from '../../player/input.js';
import { type EngineProject } from '../../project/index.js';
import { type HostedTakeEnd } from '../../project/protocol.cross.js';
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
  pass: false,
};

const end = (takeId: string): HostedTakeEnd => ({
  takeId,
  kept: 'recording',
  lostSeconds: 0.25,
});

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

  it('is refused as a try of a loop and without a recording', async () => {
    const stage = createStage();
    await expect(stage.start({ pass: true })).rejects.toThrow('loop');
    await expect(stage.start({ recordingId: undefined })).rejects.toThrow(
      'recording',
    );
    expect(stage.steps).toEqual([]);
  });
});
