import { afterEach, expect, it, vi } from 'vitest';
import { createStore } from '../../common/store.js';
import { initialEngineState } from '../../ownState.js';
import { createEngineProject } from '../index.js';
import { type CapturedPreview } from '../protocol.cross.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

it('previews the voice with the gain its take is written with, 12 dB under its level', async () => {
  const { port1, port2 } = new MessageChannel();
  vi.stubGlobal('Worker', function createWorker() {
    return port1;
  });
  vi.stubGlobal('document', new EventTarget());
  const store = createStore({
    ...initialEngineState,
    voiceLevel: {
      inputKey: 'audioinput:left',
      gainDb: 32,
      asideDb: 0,
      set: true,
      sung: true,
      songReachesMicrophone: false,
      refused: false,
      missing: false,
    },
    transport: { ...initialEngineState.transport, recording: true },
  });
  const project = createEngineProject({
    store,
    sampleRate: 48_000,
    spectrogramPort: new MessageChannel().port1,
    compileStretch: vi.fn(),
    getWaveform: vi.fn(),
    onRecordingsChanged: vi.fn(),
    onRecordingContentChanged: vi.fn(),
    onTakeRefused: vi.fn(),
    onRunMoved: vi.fn(),
    onRealtimeLost: vi.fn(),
    onUnmounted: vi.fn(),
  });
  const sent = new Promise<CapturedPreview>((resolve) => {
    port2.onmessage = (event: MessageEvent<{ payload: CapturedPreview }>) => {
      resolve(event.data.payload);
    };
  });
  const samples = new Float32Array([0.25, -0.5]);
  project.previewLiveTake({
    startMs: 0,
    frame: 0,
    sampleRate: 48_000,
    samples,
  });
  expect((await sent).samples).toEqual(new Float32Array([2.5, -5]));
  expect(samples).toEqual(new Float32Array([0.25, -0.5]));
  port1.close();
});
