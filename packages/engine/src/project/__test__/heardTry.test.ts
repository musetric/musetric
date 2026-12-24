import { afterEach, expect, it, vi } from 'vitest';
import { createStore } from '../../common/store.js';
import { type EngineStoreState, initialEngineState } from '../../ownState.js';
import { createEngineProject } from '../index.js';
import { takeStart } from './projectPage.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

const songAside: EngineStoreState['songAside'] = {
  range: undefined,
  rangeRepeat: 'cycle',
  loopTries: [],
  loopSelectedTryId: undefined,
  frameIndex: 0,
};

const createStage = (state: Partial<EngineStoreState>) => {
  const { port1, port2 } = new MessageChannel();
  vi.stubGlobal('Worker', function createWorker() {
    return port1;
  });
  vi.stubGlobal('document', new EventTarget());
  const project = createEngineProject({
    store: createStore({ ...initialEngineState, ...state }),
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
  const told = new Promise((resolve) => {
    port2.onmessage = (event: MessageEvent<{ payload: unknown }>) => {
      resolve(event.data.payload);
      port1.close();
    };
  });
  return { project, told };
};

const engines = ['browser', 'native'] as const;

it.each(
  engines.flatMap((engine) => [
    [engine, true] as const,
    [engine, false] as const,
  ]),
)(
  'reads the loudness of a try live in the %s engine only while the song is aside: %s',
  async (engine, aside) => {
    const { project, told } = createStage(aside ? { songAside } : {});
    const { port, ...start } = takeStart(new MessageChannel().port1);
    if (engine === 'browser') {
      project.startRecordingStream({ ...start, draft: true, port });
    } else {
      project.followHostedLoopTry(start);
    }
    expect(await told).toMatchObject({ takeId: 'take', heardLive: aside });
  },
);
