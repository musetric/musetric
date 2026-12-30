import {
  PlayerCommandKind,
  PlayerEventKind,
  PlayerMotionKind,
} from '@musetric/dsp/stretch';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type EngineAudioOutput } from '../../audioOutput/index.js';
import { type EngineAudioSession } from '../../audioSession/engineAudioSession.js';
import { toEpochMs } from '../../common/epochTime.cross.js';
import { createStore } from '../../common/store.js';
import { initialEngineState } from '../../ownState.js';
import { createEnginePlayer } from '../../player/index.js';
import { createEnginePosition } from '../../player/position.js';
import { createEngineSeeks } from '../../player/seeks.js';
import { type EngineProject } from '../../project/index.js';
import { createStageRoute } from '../../route/__test__/route.fixtures.js';
import { createNativeAudioThread } from '../audioThread.js';
import { type NativeBridge, type NativeEvent } from '../bridge.js';
import { createNativeOutputClock } from '../outputClock.js';

const rate = 48_000;

// eslint-disable-next-line @typescript-eslint/consistent-type-assertions
const fake = <Type>(value: object): Type => value as Type;

const silent = async () => Promise.resolve();

type OutputPlace = { frame: number; seconds: number };

const toClock = (place: OutputPlace): NativeEvent => ({
  type: 'clock',
  frame: place.frame,
  nanos: place.seconds * 1_000_000_000,
  written: place.frame + 480,
  readNanos: place.seconds * 1_000_000_000,
  xruns: 0,
  bufferFrames: 192,
  burstFrames: 96,
  processed: false,
});

const toOffset = (place: OutputPlace): unknown =>
  expect.closeTo(place.frame / rate - (toEpochMs(0) / 1000 + place.seconds), 4);

type Stream = { clocks: number[]; plays: number };

const createStreams = () => {
  const streams: Stream[] = [];
  const listeners = new Set<(event: NativeEvent) => void>();
  let placeAtOpening: OutputPlace | undefined = undefined;
  const tell = (event: NativeEvent) => {
    for (const listener of [...listeners]) {
      listener(event);
    }
  };
  const answer = (command: number, revision: number, playing: boolean) => {
    const motion = playing
      ? PlayerMotionKind.Rolling
      : PlayerMotionKind.Stopped;
    const ack = [PlayerEventKind.Ack, command, Number(playing), motion];
    tell({ type: 'events', words: [...ack, 0, revision, 0, 0, 0] });
  };
  const bridge = fake<NativeBridge>({
    open: async () => {
      streams.push({ clocks: [], plays: 0 });
      if (placeAtOpening) {
        tell(toClock(placeAtOpening));
      }
      return Promise.resolve({ output: 'a test', clockOffsetMs: 0 });
    },
    close: silent,
    listen: (listener: (event: NativeEvent) => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    command: async (words: number[]) => {
      const [kind, first, second] = words;
      const stream = streams[streams.length - 1];
      if (kind === PlayerCommandKind.SetOutputOffset) {
        stream.clocks.push(first);
      } else if (kind === PlayerCommandKind.Play) {
        stream.plays += 1;
        answer(first, second, true);
      } else if (kind === PlayerCommandKind.Stop) {
        answer(first, second, false);
      }
      return Promise.resolve();
    },
    metronome: silent,
    keepLoopTries: silent,
  });
  return {
    bridge,
    streams,
    fail: () => {
      tell({ type: 'failed', reason: 'the audio thread failed' });
    },
    tellPlace: (place: OutputPlace) => {
      tell(toClock(place));
    },
    tellAtOpening: (place: OutputPlace) => {
      placeAtOpening = place;
    },
  };
};

const ports: MessagePort[] = [];

const createFaulted = async () => {
  vi.stubGlobal('requestAnimationFrame', () => 0);
  vi.stubGlobal('cancelAnimationFrame', () => undefined);
  const { bridge, streams, fail, ...output } = createStreams();
  const outputClock = createNativeOutputClock(rate);
  const store = createStore(initialEngineState);
  store.update((state) => {
    state.frameCount = 60 * rate;
  });
  const player = createEnginePlayer({
    openAudioThread: createNativeAudioThread({
      bridge,
      outputClock,
      sampleRate: rate,
    }),
    audioOutput: fake<EngineAudioOutput>({ play: silent }),
    outputClock,
    audioSession: fake<EngineAudioSession>({}),
    route: createStageRoute({ store }),
    store,
    getProject: () => fake<EngineProject>({ requestTarget: () => undefined }),
    position: createEnginePosition(),
    seeks: createEngineSeeks(),
    connect: async () => {
      const data = new MessageChannel();
      ports.push(data.port1, data.port2);
      return Promise.resolve({
        dataPort: data.port2,
        playheadPorts: [],
        mounted: false,
      });
    },
    onStopSent: () => undefined,
    onSoundGap: () => undefined,
    rebuildOutput: silent,
    onOutputBroke: () => undefined,
  });
  await player.boot();
  await player.play();
  output.tellPlace({ frame: 10 * rate, seconds: 20 });
  fail();
  await player.stop();
  expect(store.get().statuses.player).toBe('error');
  return { ...output, player, streams };
};

describe('the stream that a Play opens after a fault', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    for (const port of ports.splice(0)) {
      port.close();
    }
  });

  it('gets its own clock, and none of the stream that died', async () => {
    const { player, streams, tellPlace } = await createFaulted();
    await player.play();
    expect(streams.map((stream) => stream.plays)).toEqual([1, 1]);
    expect(streams[1].clocks).toEqual([]);
    const place = { frame: 960, seconds: 24 };
    tellPlace(place);
    await vi.waitFor(() => {
      expect(streams[1].clocks).toEqual([toOffset(place)]);
    });
  });

  it('gets the clock that it told before the page knew that it was open', async () => {
    const { player, streams, tellAtOpening } = await createFaulted();
    const place = { frame: 960, seconds: 24 };
    tellAtOpening(place);
    await player.play();
    expect([...new Set(streams[1].clocks)]).toEqual([toOffset(place)]);
  });
});
