import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { vi } from 'vitest';
import {
  recordingStreamChannel,
  type RecordingTap,
} from '../../player/recordingStream.cross.js';
import { spectrogramDataChannel } from '../../spectrogram/protocol.cross.js';
import { engineProjectChannel } from '../protocol.cross.js';
import { createProjectWorkerRuntime } from '../runtime.worker.js';
import { type FakeSocket, stubSockets } from './fakeSocket.js';
import {
  createScriptedHost,
  type HostStorage,
  readFinishTap,
  readMessageType,
  readVoiceAsk,
  type ScriptedHost,
  type TakeRun,
} from './scriptedHost.js';

export const takeRate = 1000;
const chunkFrameCount = 16;
const reconnectWaitMs = 10_000;
const retryStepMs = 100;
const retryLimitMs = 2000;
const beatMs = 1000;
const settleRounds = 100;

export const activeRecording = {
  id: 1,
  name: 'Take',
  active: true,
  canUndo: false,
  canRedo: false,
  voice: 'none',
  empty: true,
  lost: false,
  unsaved: [],
};

export const flushPorts = async (): Promise<void> => {
  for (let index = 0; index < 8; index += 1) {
    await new Promise((resolve) => {
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = () => {
        port1.close();
        resolve(undefined);
      };
      port2.postMessage(undefined);
    });
  }
};

type Singer = {
  takeId: string;
  index: number;
  worklet: ReturnType<typeof recordingStreamChannel.inbound<MessagePort>>;
  sequence: number;
  runs: TakeRun[];
  nextStart: number | undefined;
};

const currentRun = (singer: Singer): TakeRun => {
  const last = singer.runs.at(-1);
  if (last && singer.nextStart === undefined) {
    return last;
  }
  const run = { startFrame: singer.nextStart ?? 0, samples: [] };
  singer.runs.push(run);
  singer.nextStart = undefined;
  return run;
};

const singChunk = (singer: Singer, frameCount: number) => {
  const run = currentRun(singer);
  const offset = run.samples.length;
  const runIndex = singer.runs.indexOf(run);
  const samples = Array.from(
    { length: frameCount },
    (_, index) => singer.index * 1_000_000 + runIndex * 10_000 + offset + index,
  );
  run.samples.push(...samples);
  singer.sequence += 1;
  singer.worklet.methods.chunk({
    sequence: singer.sequence,
    startFrame: run.startFrame,
    offset,
    samples: Float32Array.from(samples),
  });
};

export type EngineMessage = {
  type: string;
  payload?: {
    takeId?: string;
    reason?: string;
    loopTry?: { id: string };
    status?: string;
    cut?: boolean;
    run?: number;
    shift?: number;
  };
};

export type TakeHost = {
  received: EngineMessage[];
  stored: ReadonlyMap<string, TakeRun[]>;
  faults: string[];
  record: (takeId: string) => Promise<void>;
  sing: (frameCount: number) => void;
  seek: (startFrame: number) => void;
  stop: (tap?: RecordingTap) => Promise<void>;
  finish: () => Promise<void>;
  serve: (count?: number) => void;
  answer: (count?: number) => Promise<void>;
  settle: () => Promise<void>;
  drop: (expire?: boolean) => Promise<void>;
  reconnect: () => Promise<void>;
  connected: () => boolean;
  close: () => Promise<void>;
  open: (projectId: number) => Promise<void>;
  remove: () => Promise<void>;
  sockets: FakeSocket[];
  openSockets: () => number[];
  refusals: () => EngineMessage['payload'][];
  restorations: () => (boolean | undefined)[];
  recordElsewhere: (takeId: string) => void;
  refuseNextStart: () => void;
  leaveNextTake: () => void;
  saveLeftTakes: () => void;
  moveRun: (run: number, shift: number) => void;
  askVoice: (voice: boolean) => Promise<void>;
  failVoice: (recordingId: number) => Promise<void>;
  voiceAsks: () => object[];
  sent: () => string[];
  finishTaps: () => unknown[];
  sung: (takeId: string) => TakeRun[];
};

export const createTakeHost = async (): Promise<TakeHost> => {
  const sockets = stubSockets();
  const control = new MessageChannel();
  const player = new MessageChannel();
  const spectrogram = new MessageChannel();
  createProjectWorkerRuntime({
    stretchModule: new WebAssembly.Module(
      readFileSync(
        createRequire(import.meta.url).resolve('@musetric/dsp/stretch.wasm'),
      ),
    ),
    captureModule: new WebAssembly.Module(
      readFileSync(
        createRequire(import.meta.url).resolve('@musetric/dsp/capture.wasm'),
      ),
    ),
    sampleRate: 48_000,
    keepAwake: false,
    port: engineProjectChannel.inbound(control.port1),
    spectrogramPort: spectrogramDataChannel.outbound(spectrogram.port1),
  });
  const received: EngineMessage[] = [];
  control.port2.onmessage = (event: MessageEvent<EngineMessage>) => {
    received.push(event.data);
  };
  const engine = engineProjectChannel.outbound(control.port2);
  engine.methods.connectPlayer({ playerPort: player.port1 });
  const storage: HostStorage = { stored: new Map(), faults: [] };
  const rooms = new Map<number, ScriptedHost>();
  let up = true;
  let projectId = 0;

  const accept = () => {
    for (const socket of sockets) {
      if (up && socket.readyState === WebSocket.CONNECTING) {
        const room = rooms.get(socket.projectId);
        room?.attach(socket);
        if (!room) {
          const recording = { ...activeRecording, id: socket.projectId };
          rooms.set(
            socket.projectId,
            createScriptedHost(socket, storage, recording),
          );
        }
        socket.open();
      }
    }
  };

  const open = async (nextId: number) => {
    projectId = nextId;
    engine.methods.mount({ projectId, sampleRate: takeRate });
    await flushPorts();
    accept();
    await flushPorts();
  };

  await open(1);

  const beat = () => {
    for (const socket of sockets) {
      if (up && socket.readyState === WebSocket.OPEN) {
        socket.receive({ type: 'beat' });
      }
    }
    setTimeout(beat, beatMs);
  };
  setTimeout(beat, beatMs);

  const sung = new Map<string, TakeRun[]>();
  let singer: Singer | undefined = undefined;

  const answer = async (count?: number) => {
    for (const room of rooms.values()) {
      room.answer(count);
    }
    await flushPorts();
  };

  const serve = (count?: number) => {
    for (const room of rooms.values()) {
      room.serve(count);
    }
  };

  const endSinging = () => {
    const current = singer;
    singer = undefined;
    return current;
  };

  return {
    received,
    ...storage,
    sockets,
    openSockets: () =>
      sockets
        .filter((socket) => socket.readyState !== WebSocket.CLOSED)
        .map((socket) => socket.projectId),
    refusals: () =>
      received
        .filter((message) => message.type === 'takeRefused')
        .map((message) => message.payload),
    restorations: () =>
      received
        .filter((message) => message.type === 'realtimeRestored')
        .map((message) => message.payload?.cut),
    record: async (takeId) => {
      const stream = new MessageChannel();
      const runs: TakeRun[] = [];
      sung.set(takeId, runs);
      singer = {
        takeId,
        index: sung.size,
        worklet: recordingStreamChannel.inbound(stream.port2),
        sequence: 0,
        runs,
        nextStart: 0,
      };
      engine.methods.startRecordingStream({
        takeId,
        projectId,
        sampleRate: takeRate,
        frameCount: takeRate * 600,
        latencyFrameCount: 0,
        tempo: 1,
        transpose: 0,
        octave: 0,
        gainDb: 0,
        draft: false,
        port: stream.port1,
      });
      await flushPorts();
    },
    sing: (frameCount) => {
      for (let at = 0; singer && at < frameCount; at += chunkFrameCount) {
        singChunk(singer, Math.min(chunkFrameCount, frameCount - at));
      }
    },
    seek: (startFrame) => {
      if (singer) {
        singer.nextStart = startFrame;
      }
    },
    stop: async (tap) => {
      const current = endSinging();
      if (!current) {
        return;
      }
      current.sequence += 1;
      current.worklet.methods.flush({ sequence: current.sequence, tap });
      engine.methods.finishRecordingStream({
        takeId: current.takeId,
        sequence: current.sequence,
      });
      await flushPorts();
    },
    finish: async () => {
      const current = endSinging();
      if (!current) {
        return;
      }
      engine.methods.finishRecordingStream({
        takeId: current.takeId,
        sequence: 0,
      });
      await flushPorts();
    },
    serve,
    answer,
    settle: async () => {
      for (let round = 0; round < settleRounds; round += 1) {
        serve();
        if ([...rooms.values()].every((room) => room.idle())) {
          return;
        }
        await answer();
      }
      storage.faults.push('the host and the page never settled');
    },
    drop: async (expire = false) => {
      up = false;
      for (const room of rooms.values()) {
        room.drop(expire);
      }
      await flushPorts();
    },
    reconnect: async () => {
      await vi.advanceTimersByTimeAsync(reconnectWaitMs);
      up = true;
      accept();
      for (let waited = 0; waited < retryLimitMs; waited += retryStepMs) {
        await vi.advanceTimersByTimeAsync(retryStepMs);
        accept();
      }
      await flushPorts();
    },
    connected: () => up,
    close: async () => {
      engine.methods.unmount();
      await flushPorts();
    },
    open,
    remove: async () => {
      for (const socket of sockets) {
        socket.hangUp(1008);
      }
      await flushPorts();
    },
    recordElsewhere: (takeId) => {
      rooms.get(projectId)?.recordElsewhere(takeId);
    },
    refuseNextStart: () => {
      rooms.get(projectId)?.refuseNextStart();
    },
    leaveNextTake: () => {
      rooms.get(projectId)?.leaveNextTake();
    },
    saveLeftTakes: () => {
      rooms.get(projectId)?.saveLeftTakes();
    },
    moveRun: (run, shift) => {
      rooms.get(projectId)?.moveRun(run, shift);
    },
    askVoice: async (voice) => {
      engine.methods.sendRecordingVoice({ voice });
      await flushPorts();
    },
    failVoice: async (recordingId) => {
      for (const socket of sockets) {
        if (socket.readyState === WebSocket.OPEN) {
          socket.receive({ type: 'recording.voiceFailed', recordingId });
        }
      }
      await flushPorts();
    },
    voiceAsks: () =>
      sockets
        .flatMap((socket) => socket.sent)
        .filter((message) => typeof message === 'string')
        .flatMap(readVoiceAsk),
    sent: () =>
      sockets
        .flatMap((socket) => socket.sent)
        .map((message) =>
          typeof message === 'string' ? readMessageType(message) : 'packet',
        ),
    finishTaps: () =>
      sockets
        .flatMap((socket) => socket.sent)
        .filter((message) => typeof message === 'string')
        .flatMap(readFinishTap),
    sung: (takeId) => sung.get(takeId) ?? [],
  };
};
