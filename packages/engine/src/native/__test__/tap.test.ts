import { afterEach, describe, expect, it, vi } from 'vitest';
import { type CapturedChunk } from '../../audioSession/timedChunkPusher.cross.js';
import { createNativeBridge } from '../bridge.js';
import { createNativeInputTap } from '../tap.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const sampleRate = 44_100;
const samples = new Float32Array(441).fill(0.25);

const encode = (captureMs: number) => {
  const header = new Float64Array([0, captureMs, sampleRate, 4_800]);
  const buffer = new ArrayBuffer(header.byteLength + samples.byteLength);
  new Float64Array(buffer, 0, header.length).set(header);
  new Float32Array(buffer, header.byteLength).set(samples);
  return buffer;
};

type Delivered = { index: number; message: unknown };

type Asked = { onHeard?: { id: number }; tapped?: boolean };

const openApp = (nativeClockMs: number) => {
  const channels: ((delivered: Delivered) => void)[] = [];
  const turns: [engine: number, tapped: boolean][] = [];
  let engine: { heard: number; sent: number } | undefined = undefined;
  let engines = 0;
  const invoke = async (command: string, args: Asked = {}) => {
    if (command === 'plugin:engine|clock') {
      return Promise.resolve(nativeClockMs);
    }
    if (command === 'plugin:engine|open') {
      engines += 1;
      engine = { heard: args.onHeard?.id ?? 0, sent: 0 };
      return Promise.resolve({ output: 'fake' });
    }
    if (command === 'plugin:engine|close') {
      engine = undefined;
    }
    if (command === 'plugin:engine|tap_input') {
      if (!engine) {
        return Promise.reject(new Error('the native engine is not open'));
      }
      turns.push([engines, args.tapped === true]);
    }
    return Promise.resolve(undefined);
  };
  vi.stubGlobal('window', {
    __TAURI_INTERNALS__: {
      invoke,
      transformCallback: (callback: (delivered: Delivered) => void) =>
        channels.push(callback) - 1,
      unregisterCallback: () => undefined,
    },
  });
  return {
    turns,
    send: (message: ArrayBuffer) => {
      if (engine) {
        channels[engine.heard]?.({ index: engine.sent, message });
        engine.sent += 1;
      }
    },
  };
};

const openTap = (nativeClockMs = 0) => {
  const app = openApp(nativeClockMs);
  vi.spyOn(performance, 'now').mockReturnValue(2_000);
  vi.spyOn(console, 'error').mockReturnValue();
  const bridge = createNativeBridge();
  const captured: CapturedChunk[] = [];
  const tap = createNativeInputTap(bridge, (chunk) => {
    captured.push(chunk);
  });
  return { ...app, bridge, tap, captured };
};

describe('the input tap of the native engine', () => {
  it('hands on a chunk at the time and the rate of its capture', async () => {
    const { bridge, tap, captured, send } = openTap(10_000);

    await bridge.open();
    await tap.hold('take', true);
    send(encode(9_970));
    await tap.hold('take', false);
    await tap.hold('take', true);
    send(encode(9_980));

    expect(captured).toEqual([
      { startMs: 1_970, frame: 4_800, sampleRate, samples },
      { startMs: 1_980, frame: 4_800, sampleRate, samples },
    ]);
  });

  it('taps the input while a take records and stops after it', async () => {
    const { bridge, tap, turns } = openTap();

    await bridge.open();
    await tap.hold('take', true);
    await tap.hold('take', false);

    expect(turns).toEqual([
      [1, true],
      [1, false],
    ]);
  });

  it('keeps a measured tap open after the take', async () => {
    const { bridge, tap, turns } = openTap();

    await bridge.open();
    await tap.hold('measure', true);
    await tap.hold('take', true);
    await tap.hold('take', false);

    expect(turns).toEqual([[1, true]]);
  });

  it('taps the take after one that failed with its engine', async () => {
    const { bridge, tap, turns } = openTap();

    await bridge.open();
    await tap.hold('take', true);
    await bridge.close();
    await expect(tap.hold('take', false)).rejects.toThrow('not open');
    await bridge.open();
    await tap.hold('take', true);

    expect(turns).toEqual([
      [1, true],
      [2, true],
    ]);
  });

  it('taps a take whose press opened the engine', async () => {
    const { bridge, tap, turns } = openTap();

    await expect(tap.hold('take', true)).rejects.toThrow('not open');
    await bridge.open();

    await vi.waitFor(() => {
      expect(turns).toEqual([[1, true]]);
    });
  });

  it('taps every engine that opens under a measure', async () => {
    const { bridge, tap, turns } = openTap();

    await bridge.open();
    await tap.hold('measure', true);
    await bridge.close();
    await bridge.open();

    await vi.waitFor(() => {
      expect(turns).toEqual([
        [1, true],
        [2, true],
      ]);
    });
  });
});
