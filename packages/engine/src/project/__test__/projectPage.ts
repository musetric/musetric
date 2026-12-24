import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, onTestFinished, vi } from 'vitest';
import { spectrogramDataChannel } from '../../spectrogram/protocol.cross.js';
import { engineProjectChannel } from '../protocol.cross.js';
import { createProjectWorkerRuntime } from '../runtime.worker.js';
import { type FakeSocket, stubSockets } from './fakeSocket.js';
import { type EngineMessage, flushPorts } from './takeHost.js';

export const rate = 48000;

export const stubStemWorkers = () => {
  const location = { href: 'http://127.0.0.1:47205/' };
  let booting: Promise<unknown> = Promise.resolve();
  vi.stubGlobal('Worker', function createWorker() {
    const { port1, port2 } = new MessageChannel();
    booting = booting.then(async () => {
      vi.resetModules();
      vi.stubGlobal('self', Object.assign(port2, { location }));
      await import('../stemPages.worker.js');
    });
    return port1;
  });
};

const missingProjectCloseCode = 1008;

const forgetProject = (sockets: FakeSocket[]) => {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  for (const socket of sockets) {
    socket.hangUp(missingProjectCloseCode);
  }
  errors.mockRestore();
};

export const createProject = () => {
  const sockets = stubSockets();
  stubStemWorkers();
  const control = new MessageChannel();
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
    if (event.data.type !== 'takeHeard') {
      received.push(event.data);
    }
  };
  let takes: { key: string }[] = [];
  spectrogram.port2.onmessage = (
    event: MessageEvent<{ payload?: { takes?: { key: string }[] } }>,
  ) => {
    takes = event.data.payload?.takes ?? takes;
  };
  const engine = engineProjectChannel.outbound(control.port2);
  onTestFinished(async () => {
    engine.methods.unmount();
    await flushPorts();
    forgetProject(sockets);
  });
  const told = async (type: string) =>
    vi.waitFor(
      () => {
        const message = received.at(-1);
        expect(message?.type).toBe(type);
        return message?.payload;
      },
      { timeout: 4000 },
    );
  return {
    engine: engine.methods,
    received,
    sockets,
    shownTakes: () => takes.map((take) => take.key),
    told,
    open: async (projectId: number) => {
      engine.methods.mount({ projectId, sampleRate: rate });
      return told('mounted');
    },
  };
};

export const takeStart = (port: MessagePort) => ({
  takeId: 'take',
  projectId: 1,
  sampleRate: rate,
  frameCount: rate,
  latencyFrameCount: 0,
  tempo: 1,
  transpose: 0,
  octave: 0,
  gainDb: 0,
  draft: false,
  heardLive: false,
  port,
});
