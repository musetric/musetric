import { stemTypes } from '@musetric/audio/es';
import { type WaveformPart } from '@musetric/audio/waveform';
import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';
import { flushPorts } from '../../project/__test__/takeHost.js';
import {
  waveformChannel,
  type WaveformOutboundMethods,
} from '../protocol.cross.js';
import { createWaveformRuntime } from '../runtime.worker.js';

const drawn = vi.hoisted((): number[][] => []);

vi.mock('@musetric/audio/waveform', () => ({
  createWaveformProcessor: () => ({
    render: (parts: readonly WaveformPart[]) => {
      drawn.push(parts.flatMap(({ wavePeaks }) => [...wavePeaks]));
    },
    setColors: () => undefined,
  }),
}));

vi.mock('@musetric/utils/cross/offscreenCanvas', () => ({
  setOffscreenCanvasSize: () => undefined,
}));

type Asked = {
  projectId: number;
  signal: AbortSignal | undefined;
  answer: () => void;
};

const serveHost = (hangs: (url: string) => boolean, heedsAbort = true) => {
  const requests: Asked[] = [];
  vi.spyOn(axios, 'request').mockImplementation(async (config) => {
    const url = config.url ?? '';
    const projectId = Number(/project\/(\d+)/.exec(url)?.[1]);
    const signal =
      config.signal instanceof AbortSignal ? config.signal : undefined;
    const { promise, resolve, reject } = Promise.withResolvers<{
      data: ArrayBuffer;
    }>();
    const answer = () => {
      resolve({ data: new Float32Array(4).fill(projectId / 4).buffer });
    };
    requests.push({ projectId, signal, answer });
    if (!hangs(url)) {
      answer();
    } else if (heedsAbort) {
      signal?.addEventListener('abort', () => {
        reject(new Error('The request was given up'));
      });
    }
    return promise;
  });
  return requests;
};

const openWaveform = () => {
  const { port1, port2 } = new MessageChannel();
  createWaveformRuntime({
    port: waveformChannel.inbound(port1),
    keepAwake: false,
  });
  const states: string[] = [];
  waveformChannel.outbound(port2).bindHandlers({
    booted: () => undefined,
    setStemState: (state) => {
      states.push(`${state.stemType} ${state.status}`);
    },
    setRecordingState: (state) => {
      states.push(`recording ${state.status}`);
    },
  });
  const send = (type: keyof WaveformOutboundMethods, payload?: object) => {
    port2.postMessage({ type, payload });
  };
  const view = {
    canvas: {},
    colors: { foreground: '#fff', background: '#000' },
    viewSize: { width: 4, height: 4 },
    frameCount: 4,
  };
  return {
    states,
    mountStems: (projectId: number) => {
      for (const stemType of stemTypes) {
        send('mountStem', { ...view, projectId, stemType });
      }
    },
    unmountStems: () => {
      for (const stemType of stemTypes) {
        send('unmountStem', { stemType });
      }
    },
    mountRecording: (projectId: number, recordingId: number) => {
      send('mountRecording', { ...view, projectId, recordingId });
    },
    send,
  };
};

afterEach(() => {
  drawn.length = 0;
  vi.restoreAllMocks();
});

it('asks for the waves of the next project while one of the last hangs', async () => {
  const errors = vi.spyOn(console, 'error');
  const requests = serveHost((url) => url.includes('/project/1/master/lead/'));
  const waveform = openWaveform();
  waveform.mountStems(1);
  await vi.waitFor(() => {
    expect(requests).toHaveLength(3);
  });

  waveform.unmountStems();
  waveform.mountStems(2);
  await vi.waitFor(() => {
    expect(requests).toHaveLength(6);
  });
  await flushPorts();
  waveform.unmountStems();

  expect(requests.map((asked) => asked.projectId)).toEqual([1, 1, 1, 2, 2, 2]);
  expect(requests[0].signal?.aborted).toBe(true);
  expect(waveform.states).toEqual([
    'backing success',
    'instrumental success',
    'lead success',
    'backing success',
    'instrumental success',
  ]);
  expect(errors).not.toHaveBeenCalled();
});

it('draws nothing of a left project whose wave comes after the next one', async () => {
  const requests = serveHost((url) => url.includes('/project/1/'), false);
  const waveform = openWaveform();
  waveform.mountStems(1);
  await vi.waitFor(() => {
    expect(requests).toHaveLength(3);
  });
  waveform.unmountStems();
  waveform.mountStems(2);
  await vi.waitFor(() => {
    expect(waveform.states).toHaveLength(3);
  });

  for (const asked of requests.slice(0, 3)) {
    asked.answer();
  }
  await flushPorts();
  waveform.unmountStems();

  expect(drawn.flat().every((peak) => peak === 0.5)).toBe(true);
  expect(waveform.states).toEqual(
    stemTypes.map((stemType) => `${stemType} success`),
  );
});

it('keeps the live peaks that came while the wave of a recording was asked for', async () => {
  const requests = serveHost(() => true, false);
  const waveform = openWaveform();
  waveform.mountRecording(2, 7);
  await vi.waitFor(() => {
    expect(requests).toHaveLength(1);
  });

  waveform.send('applyRecordingPeakPatch', {
    recordingId: 7,
    startPeakIndex: 1,
    peaks: Float32Array.of(0.75, -0.75),
  });
  await flushPorts();
  requests[0].answer();
  await flushPorts();
  waveform.send('unmountRecording');

  expect(drawn.at(-1)).toEqual([0.5, 0.5, 0.75, -0.75]);
  expect(waveform.states).toEqual(['recording success']);
});

it('draws a try over the recording until the recording holds it', async () => {
  const requests = serveHost(() => true, false);
  const waveform = openWaveform();
  const isWave = [0.5, 0.5, 0.5, 0.5];
  waveform.mountRecording(2, 7);
  await vi.waitFor(() => {
    expect(requests).toHaveLength(1);
  });
  requests[0].answer();
  await flushPorts();

  const patch = { tryId: 'sung', start: 0.25, pointLength: 0.125 };
  waveform.send('drawTry', {
    ...patch,
    firstPoint: 0,
    peaks: Float32Array.of(-0.25, 0.25, 0, 0),
  });
  waveform.send('drawTry', {
    ...patch,
    firstPoint: 1,
    peaks: Float32Array.of(-0.75, 0.75),
  });
  await flushPorts();
  const isSung = [...isWave, -0.25, 0.25, -0.75, 0.75];
  expect(drawn.at(-1)).toEqual(isSung);

  waveform.send('hideTry', { tryId: 'sung', inserted: true });
  await vi.waitFor(() => {
    expect(requests).toHaveLength(2);
  });
  waveform.send('setView', { view: { from: 0, to: 0.5 } });
  await flushPorts();
  expect(drawn.at(-1)).toEqual(isSung);
  requests[1].answer();
  await flushPorts();
  waveform.send('unmountRecording');
  expect(drawn.at(-1)).toEqual(isWave);
});
