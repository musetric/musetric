import { type SpectrogramSource } from '@musetric/spectrogram';
import {
  averageMetrics,
  createSpectrogramProcessor,
  getGpuDevice,
  type SpectrogramProcessorMetrics,
} from '@musetric/spectrogram/gpu';
import { createAnimationFrameLoop } from '@musetric/utils/cross/animationFrameLoop';
import { createThrottleTime } from '@musetric/utils/cross/throttleTime';
import { createAwakeWorker } from '../common/awakeWorker.worker.js';
import { type Playhead } from '../player/playhead.cross.js';
import {
  type CapturedPreview,
  type ContextPreview,
} from './livePreview.cross.js';
import {
  type spectrogramChannel,
  type spectrogramDataChannel,
  spectrogramLeadKey,
} from './protocol.cross.js';
import { createRecordingSource } from './recordingSource.worker.js';
import { type RenderListener } from './renderHook.worker.js';
import {
  createTrackPages,
  toPlainSource,
  type TrackPages,
} from './trackPages.worker.js';
import { createViewWindowState } from './viewWindow.worker.js';

export type CreateSpectrogramRuntimeOptions = {
  port: ReturnType<
    typeof spectrogramChannel.inbound<DedicatedWorkerGlobalScope>
  >;
  dataPort: ReturnType<typeof spectrogramDataChannel.inbound<MessagePort>>;
  playhead: Playhead;
  convertPreview: (preview: CapturedPreview) => ContextPreview | undefined;
  profiling?: boolean;
  onRendered?: RenderListener;
};

export const createSpectrogramRuntime = async (
  options: CreateSpectrogramRuntimeOptions,
) => {
  const { port, dataPort, playhead, convertPreview, profiling, onRendered } =
    options;

  let lastStatus: 'pending' | 'error' | 'success' | undefined = undefined;
  const setStatus = (status: 'pending' | 'error' | 'success') => {
    if (status === lastStatus) {
      return;
    }
    lastStatus = status;
    port.methods.setState({ status });
  };

  const device = await getGpuDevice(profiling);
  const awakeWorker = createAwakeWorker();

  const metricsBuffer: SpectrogramProcessorMetrics[] = [];
  let lastMetrics: SpectrogramProcessorMetrics | undefined = undefined;
  const logMetrics = createThrottleTime(() => {
    console.table(averageMetrics(metricsBuffer.splice(0)));
  }, 500);

  const createProcessor = () =>
    createSpectrogramProcessor({
      device,
      framesInFlight: 2,
      onMetrics: profiling
        ? (metrics) => {
            lastMetrics = metrics;
            metricsBuffer.push(metrics);
            logMetrics();
          }
        : undefined,
    });

  let processor = createProcessor();
  let lead: { pages: TrackPages; source: SpectrogramSource } | undefined =
    undefined;
  const recording = createRecordingSource();
  let trackProgress = 0;
  let frameCount = 0;
  let playing = false;
  let rendering = false;
  const viewWindow = createViewWindowState();

  const render = async () => {
    if (lead) {
      recording.prepare(viewWindow.span(trackProgress * frameCount));
    }
    const samples = lead
      ? {
          lead: lead.source,
          recording: recording.get(lead.source.length),
        }
      : {};
    const view = viewWindow.view(trackProgress * frameCount);
    if (view) {
      processor.updateConfig(view);
    }
    const liveEnd = recording.liveEnd();
    const ok = await processor.render(
      samples,
      trackProgress,
      liveEnd === undefined ? {} : { recording: liveEnd },
    );
    if (lead) {
      lead.pages.sweep();
      recording.sweep();
      const requests = [
        { key: spectrogramLeadKey, indices: lead.pages.takeWanted() },
        ...recording.takeWanted(),
      ];
      for (const request of requests) {
        if (request.indices.length > 0) {
          dataPort.methods.requestPages(request);
        }
      }
    }
    if (!ok || !lead) {
      return;
    }
    setStatus('success');
  };

  const playheadTrackProgress = () => {
    if (frameCount <= 0) {
      return trackProgress;
    }
    return Math.min(1, Math.max(0, playhead.readFrameIndex() / frameCount));
  };

  const renderFromPlayhead = async () => {
    if (rendering) {
      return;
    }
    rendering = true;
    try {
      trackProgress = playheadTrackProgress();
      const startedAt = performance.timeOrigin + performance.now();
      const writtenEnd = recording.liveEnd();
      lastMetrics = undefined;
      await render();
      if (onRendered) {
        await onRendered({
          processor,
          device,
          metrics: lastMetrics,
          startedAt,
          playing,
          playheadFrame: trackProgress * frameCount,
          writtenEnd,
        });
      }
    } finally {
      rendering = false;
    }
  };

  const renderLoop = createAnimationFrameLoop(renderFromPlayhead);
  let renderRequest = 0;
  const fillLoop = createAnimationFrameLoop(async () => {
    if (playing) {
      return false;
    }
    if (rendering) {
      return true;
    }
    const request = renderRequest;
    await renderFromPlayhead();
    return (
      request !== renderRequest ||
      processor.hasPendingWork() ||
      playhead.read().rate !== 0
    );
  });

  const renderPaused = () => {
    renderRequest += 1;
    fillLoop.start();
  };

  dataPort.bindHandlers({
    mount: async (message) => {
      const pages = createTrackPages(message.lead);
      lead = { pages, source: toPlainSource(message.lead.frameCount, pages) };
      recording.clear();
      recording.setTakes(message);
      await render();
    },
    putPage: (message) => {
      const { key, index, samples } = message;
      const trackKey = key === spectrogramLeadKey ? 'lead' : 'recording';
      const range =
        trackKey === 'lead'
          ? lead?.pages.put(index, samples)
          : recording.put(key, index, samples);
      if (range) {
        processor.invalidateSamples([{ trackKey, ...range }]);
      }
      if (!playing) {
        renderPaused();
      }
    },
    unmount: async () => {
      lead = undefined;
      recording.clear();
      setStatus('pending');
      await render();
    },
    setTakes: (message) => {
      recording.setTakes(message);
      if (!playing) {
        renderPaused();
      }
    },
    writeLiveTake: (message) => {
      const range = recording.writeLiveTake(message.offset, message.samples);
      if (!range) {
        return;
      }
      processor.invalidateSamples([{ trackKey: 'recording', ...range }]);
      if (!playing) {
        renderPaused();
      }
    },
  });

  port.bindHandlers({
    connectPlayhead: (message) => {
      playhead.connect(message.playheadPort);
    },
    mount: async (message) => {
      awakeWorker.setActive(true);
      try {
        trackProgress = message.trackProgress;
        viewWindow.remember(message.config);
        processor.dispose();
        processor = createProcessor();
        processor.updateConfig(message.config);
        await render();
        if (playing) {
          renderLoop.start();
        } else if (processor.hasPendingWork()) {
          fillLoop.start();
        }
      } catch (error) {
        console.error('Failed to render spectrogram', error);
        setStatus('error');
      }
    },
    unmount: () => {
      awakeWorker.setActive(false);
      renderLoop.stop();
      fillLoop.stop();
      processor.dispose();
      processor = createProcessor();
      trackProgress = 0;
      frameCount = 0;
      setStatus('pending');
    },
    setTrackProgress: (message) => {
      trackProgress = message.trackProgress;
      if (frameCount > 0) {
        playhead.writeFrameIndex(
          Math.round(message.trackProgress * frameCount),
          message.revision,
        );
      }
      if (!playing) {
        renderPaused();
      }
    },
    setFrameCount: (message) => {
      frameCount = message.frameCount;
    },
    setPlaying: (message) => {
      playing = message.playing;
      if (playing) {
        renderLoop.start();
        return;
      }
      renderLoop.stop();
      renderPaused();
    },
    updateConfig: (message) => {
      viewWindow.remember(message.patch);
      processor.updateConfig(viewWindow.filter(message.patch));
      if (!playing) {
        renderPaused();
      }
    },
    setViewWindow: (message) => {
      const restore = viewWindow.set(message.window);
      if (restore) {
        processor.updateConfig(restore);
      }
      if (!playing) {
        renderPaused();
      }
    },
    previewLiveTake: (message) => {
      const preview = convertPreview(message);
      if (!preview) {
        return;
      }
      const { rate, revision } = playhead.read();
      const range = recording.previewLiveTake({
        songFrame: playhead.readFrameIndexAt(preview.capturedAt),
        revision,
        held: rate === 0,
        samples: preview.samples,
      });
      if (range) {
        processor.invalidateSamples([{ trackKey: 'recording', ...range }]);
      }
    },
  });
};
