import {
  type SpectrogramProcessor,
  type SpectrogramProcessorMetrics,
} from '@musetric/spectrogram/gpu';
import { defaultSampleRate } from '@musetric/utils';
import { findDrawnEdges, pickNewestColumns } from '../analysis/edges.js';
import { openWorkerChannel, type SpectrogramLog } from './workerChannel.js';

const probeEvery = 3;
const energyFrequency = 1000;

type RenderedFrame = {
  processor: SpectrogramProcessor;
  device: GPUDevice;
  metrics: SpectrogramProcessorMetrics | undefined;
  startedAt: number;
  playing: boolean;
  playheadFrame: number;
  writtenEnd: number | undefined;
};

type WorkerHooks = {
  setRenderListener: (
    listener: ((frame: RenderedFrame) => Promise<void>) | undefined,
  ) => void;
};

declare const musetricSpectrogram: WorkerHooks;

type LiveFrame = RenderedFrame & { writtenEnd: number };

const createEdgeProbe = (
  edges: SpectrogramLog['edges'],
  sampleRate: number,
) => {
  let renderCount = 0;
  return async (frame: LiveFrame) => {
    renderCount += 1;
    if (renderCount % probeEvery !== 0) {
      return;
    }
    const renderedAt = performance.timeOrigin + performance.now();
    const line = await frame.processor.readFundamentalLine('recording');
    if (!line) {
      return;
    }
    const energy = await frame.processor.readColumnEnergy(
      'recording',
      energyFrequency,
    );
    const { startedAt, playheadFrame, writtenEnd } = frame;
    edges.push({
      ...findDrawnEdges(line, energy, playheadFrame, sampleRate),
      startedAt,
      playheadFrame,
      renderedAt,
      writtenEnd,
      newest: energy && pickNewestColumns(energy, writtenEnd, sampleRate),
    });
  };
};

const createLog = (): SpectrogramLog => ({
  drawn: [],
  frames: [],
  edges: [],
});

const createFrameListener = (log: SpectrogramLog) => {
  const probeEdges = createEdgeProbe(log.edges, defaultSampleRate);
  return async (frame: RenderedFrame) => {
    const { startedAt, playing, playheadFrame, writtenEnd } = frame;
    log.drawn.push([startedAt, playheadFrame, playing ? 1 : 0]);
    const submittedAt = performance.timeOrigin + performance.now();
    void frame.device.queue.onSubmittedWorkDone().then(() => {
      log.frames.push({
        startedAt,
        submittedAt,
        doneAt: performance.timeOrigin + performance.now(),
        playing,
        playheadFrame,
        metrics: { ...frame.metrics },
      });
    });
    if (playing && writtenEnd !== undefined) {
      await probeEdges({ ...frame, writtenEnd });
    }
  };
};

const serveFrames = () => {
  const channel = openWorkerChannel();
  let log = createLog();
  channel.listen((message) => {
    if (message.kind === 'watchFrames') {
      log = createLog();
      musetricSpectrogram.setRenderListener(createFrameListener(log));
      channel.post({ kind: 'framesWatched' });
    }
    if (message.kind === 'takeFrames') {
      musetricSpectrogram.setRenderListener(undefined);
      channel.post({ kind: 'framesTaken', log });
    }
  });
};

serveFrames();
