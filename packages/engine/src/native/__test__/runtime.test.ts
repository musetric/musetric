import { PlayerEventKind } from '@musetric/dsp/stretch';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  playerChannel,
  playerDataChannel,
  type PlayerTakeTrack,
} from '../../player/protocol.cross.js';
import { heldTakeKey } from '../../player/takeKey.cross.js';
import {
  type NativeBridge,
  type NativeEvent,
  type NativeTake,
} from '../bridge.js';
import { createNativeRuntime } from '../runtime.js';

// eslint-disable-next-line @typescript-eslint/consistent-type-assertions
const fake = <Type>(value: object): Type => value as Type;

const laidTake = (track: number, key: string): PlayerTakeTrack => ({
  track,
  key,
  frameCount: 9_600,
  pageStarts: [0],
  songStartFrame: 4_800,
  tempo: 0.75,
  transpose: -2,
  octave: 1,
  gainDb: 0,
  sounding: true,
});

const createStage = async () => {
  const listeners = new Set<(event: NativeEvent) => void>();
  const laid: NativeTake[][] = [];
  const told: string[] = [];
  let takeFramesSent = 0;
  const commands = new MessageChannel();
  const data = new MessageChannel();
  const runtime = createNativeRuntime({
    bridge: fake<NativeBridge>({
      listen: (listener: (event: NativeEvent) => void) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      open: async () => Promise.resolve({ output: {} }),
      close: async () => Promise.resolve(),
      setTakes: async (takes: NativeTake[]) => {
        laid.push(takes);
        return Promise.resolve();
      },
      measure: async () => Promise.resolve({ takeFramesSent }),
    }),
    port: commands.port2,
    onOpened: () => undefined,
    onClock: () => undefined,
    onReopened: () => undefined,
  });
  const page = playerChannel.outbound(commands.port1);
  const booted = new Promise<void>((resolve) => {
    page.bindHandlers({
      booted: resolve,
      setPlaying: () => undefined,
      recordingFlushed: (flushed) => {
        told.push(`flushed ${String(flushed.sequence)}`);
      },
      recordingPassStarted: () => {
        told.push('pass started');
      },
      recordingPassEnded: (pass) => {
        told.push(pass.complete ? 'pass ended' : 'pass broken');
      },
      loopTurned: (turn) => {
        told.push(
          `turned ${String(turn.revision)} ${String(turn.fromFrame)}-${String(turn.toFrame)} at ${String(turn.outputFrame)}`,
        );
      },
      mounted: () => undefined,
      outputClosed: () => undefined,
      outputBroke: () => undefined,
      failed: (failure) => {
        told.push(failure.reason);
      },
      measured: (measured) => {
        told.push(`sent ${String(measured.takeFramesSent)}`);
      },
    });
  });
  page.methods.boot({ dataPort: data.port2, playheadPorts: [] });
  await booted;
  return {
    laid,
    told,
    project: playerDataChannel.outbound(data.port1),
    measure: page.methods.measure,
    post: (words: number[]) => {
      for (const listener of listeners) {
        listener({ type: 'events', words });
      }
    },
    sendTake: (frameCount: number) => {
      takeFramesSent += frameCount;
    },
    failEngine: (reason: string) => {
      for (const listener of listeners) {
        listener({ type: 'failed', reason });
      }
    },
    close: () => {
      runtime.close();
      commands.port1.close();
      data.port1.close();
    },
  };
};

describe('the native engine behind the ports of the player', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('tells the frames a take got after the fault was asked for, before the failure', async () => {
    vi.stubEnv('frontendMeasure', 'true');
    const { measure, sendTake, failEngine, told, close } = await createStage();
    sendTake(1_024);
    measure({ fault: 'uncaught' });
    await vi.waitFor(() => {
      expect(told).toEqual(['sent 1024']);
    });
    sendTake(256);
    failEngine('the audio thread failed');
    await vi.waitFor(() => {
      expect(told).toEqual([
        'sent 1024',
        'sent 1280',
        'the audio thread failed',
      ]);
    });
    close();
  });

  it('tells a failure alone outside the measure build', async () => {
    const { failEngine, told, close } = await createStage();
    failEngine('the audio thread failed');
    await vi.waitFor(() => {
      expect(told).toEqual(['the audio thread failed']);
    });
    close();
  });

  it('plays a stored take and a try that it holds itself', async () => {
    const { project, laid, close } = await createStage();
    project.methods.setTakes({
      takes: [laidTake(3, 'blob:abc'), laidTake(4, heldTakeKey('first', 0))],
      residentPageLimit: 16,
    });
    await vi.waitFor(() => {
      expect(laid).toHaveLength(1);
    });
    expect(laid[0]).toMatchObject([
      { track: 3, sound: { blob: 'abc' } },
      { track: 4, sound: { loopTry: 'first' }, songStartFrame: 4_800 },
    ]);
    close();
  });

  it('tells where a pass of the loop began and how it ended', async () => {
    const { post, told, close } = await createStage();
    post([
      PlayerEventKind.RecordingPassStarted,
      PlayerEventKind.RecordingPassEnded,
      1,
      PlayerEventKind.RecordingPassStarted,
      PlayerEventKind.RecordingPassEnded,
      0,
      PlayerEventKind.RecordingFlushed,
      7,
      0,
      0,
      -1,
    ]);
    await vi.waitFor(() => {
      expect(told).toEqual([
        'pass started',
        'pass ended',
        'pass started',
        'pass broken',
        'flushed 7',
      ]);
    });
    close();
  });

  it('tells each turn of the loop with the output frame it was heard at', async () => {
    const { post, told, close } = await createStage();
    post([
      PlayerEventKind.LoopTurned,
      3,
      4_800,
      14_400,
      96_000,
      PlayerEventKind.LoopTurned,
      3,
      4_800,
      14_400,
      105_600,
    ]);
    await vi.waitFor(() => {
      expect(told).toEqual([
        'turned 3 4800-14400 at 96000',
        'turned 3 4800-14400 at 105600',
      ]);
    });
    close();
  });
});
