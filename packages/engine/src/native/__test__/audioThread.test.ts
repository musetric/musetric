import { PlayerCommandKind, PlayerEventKind } from '@musetric/dsp/stretch';
import { expect, it } from 'vitest';
import { playerChannel } from '../../player/protocol.cross.js';
import { createNativeAudioThread } from '../audioThread.js';
import { type NativeBridge, type NativeEvent } from '../bridge.js';

// eslint-disable-next-line @typescript-eslint/consistent-type-assertions
const fake = <Type>(value: object): Type => value as Type;

const silent = async () => Promise.resolve();

const createBridge = () => {
  const listeners: ((event: NativeEvent) => void)[] = [];
  return fake<NativeBridge>({
    open: async () => Promise.resolve({ output: 'a test', clockOffsetMs: 0 }),
    close: silent,
    listen: (listener: (event: NativeEvent) => void) => {
      listeners.push(listener);
      return () => undefined;
    },
    command: async (words: number[]) => {
      if (words[0] === PlayerCommandKind.Play) {
        const ack = [PlayerEventKind.Ack, words[1], 1, 1, 0, words[2], 0, 0, 0];
        for (const listener of listeners) {
          listener({ type: 'events', words: ack });
        }
      }
      return Promise.resolve();
    },
  });
};

const runMicrotasks = async () => {
  for (let turn = 0; turn < 20; turn += 1) {
    await Promise.resolve();
  }
};

it('answers a command without a task of the event loop, which a frozen page does not run', async () => {
  const thread = await createNativeAudioThread({
    bridge: createBridge(),
    outputClock: {
      read: () => undefined,
      subscribe: () => () => undefined,
      whenSettled: silent,
      whenRead: silent,
      wake: silent,
      setActive: () => undefined,
      keepRunning: () => () => undefined,
      rests: () => false,
      leave: () => undefined,
      comeBack: () => undefined,
      changeOutput: () => undefined,
      readStand: () => undefined,
      attach: () => undefined,
      open: () => undefined,
      close: () => undefined,
      update: () => undefined,
      reopen: () => undefined,
    },
    sampleRate: 48_000,
  })();
  const acked: number[] = [];
  const failures: string[] = [];
  const port = playerChannel.outboundSync(thread.port, (handler, payload) => {
    handler(payload);
  });
  port.bindHandlers({
    booted: () => undefined,
    mounted: () => undefined,
    failed: (message) => {
      failures.push(message.reason);
    },
    outputClosed: () => undefined,
    outputBroke: () => undefined,
    outputReady: () => undefined,
    recordingFlushed: () => undefined,
    recordingPassStarted: () => undefined,
    recordingPassEnded: () => undefined,
    loopTurned: () => undefined,
    measured: () => undefined,
    setPlaying: (message) => {
      acked.push(message.command);
    },
  });
  const data = new MessageChannel();
  port.methods.boot({
    dataPort: data.port2,
    playheadPorts: [thread.createChannel().port1],
  });
  await runMicrotasks();
  port.methods.play({
    command: 5,
    revision: 1,
    pauses: 0,
    latencyFrameCount: 0,
    inputLatencyFrameCount: 0,
  });
  await runMicrotasks();
  thread.close();
  data.port1.close();
  expect(failures).toEqual([]);
  expect(acked).toEqual([5]);
});
