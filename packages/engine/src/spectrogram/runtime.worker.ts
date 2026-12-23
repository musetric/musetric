import { type SpectrogramSource } from '@musetric/spectrogram';
import {
  averageMetrics,
  createPitchTracker,
  createSpectrogramProcessor,
  getGpuDevice,
  type SpectrogramProcessorMetrics,
} from '@musetric/spectrogram/gpu';
import { createAnimationFrameLoop } from '@musetric/utils/cross/animationFrameLoop';
import { createThrottleTime } from '@musetric/utils/cross/throttleTime';
import { createAwakeThread } from '../common/awakeThread.cross.js';
import { type Playhead } from '../player/playhead.cross.js';
import {
  type spectrogramChannel,
  type spectrogramDataChannel,
  spectrogramLeadKey,
} from './protocol.cross.js';
import {
  createRecordingPitch,
  trackedColumns,
} from './recordingPitch.worker.js';
import { createRecordingSource } from './recordingSource.worker.js';
import { type RenderListener } from './renderHook.worker.js';
import { createRetryWake } from './retryWake.worker.js';
import {
  createTrackPages,
  toPlainSource,
  type TrackPages,
} from './trackPages.worker.js';
import { createViewJump } from './viewJump.worker.js';
import { createViewWindowState } from './viewWindow.worker.js';

export type CreateSpectrogramRuntimeOptions = {
  port: ReturnType<
    typeof spectrogramChannel.inbound<DedicatedWorkerGlobalScope>
  >;
  dataPort: ReturnType<typeof spectrogramDataChannel.inbound<MessagePort>>;
  playhead: Playhead;
  profiling?: boolean;
  keepAwake: boolean;
  onRendered?: RenderListener;
};

export const createSpectrogramRuntime = async (
  options: CreateSpectrogramRuntimeOptions,
) => {
  const { port, dataPort, playhead, profiling, keepAwake, onRendered } =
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
  const awakeThread = createAwakeThread(keepAwake);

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
  let mounted = false;
  let rendering = false;
  const viewWindow = createViewWindowState();
  const viewJump = createViewJump();
  let holding = false;

  const recordingPitch = createRecordingPitch({
    createTracker: () =>
      createPitchTracker({ device, columns: trackedColumns }),
    requestPages: dataPort.methods.requestPages,
  });

  const requestPages = () => {
    if (!lead) {
      return;
    }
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
  };

  const holdsJump = (frameIndex: number) => {
    const shown = viewWindow.span(frameIndex, 0);
    if (!lead || !shown) {
      return false;
    }
    const missing = Math.max(
      lead.pages.missingFrames(shown.from, shown.to),
      recording.missingFrames(shown),
    );
    return viewJump.holds(
      shown,
      missing / (shown.to - shown.from),
      performance.now(),
    );
  };

  const render = async () => {
    const frameIndex = trackProgress * frameCount;
    if (lead) {
      recording.prepare(viewWindow.span(frameIndex));
    }
    holding = holdsJump(frameIndex);
    if (holding) {
      requestPages();
      return;
    }
    const samples = lead
      ? {
          lead: lead.source,
          recording: recording.get(lead.source.length),
        }
      : {};
    const view = viewWindow.view(frameIndex);
    if (view) {
      processor.updateConfig(view);
    }
    const liveEnd = recording.liveEnd();
    const ok = await processor.render(
      samples,
      trackProgress,
      liveEnd === undefined ? {} : { recording: liveEnd },
    );
    requestPages();
    if (!ok || !lead) {
      return;
    }
    viewJump.drawn();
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
      if (onRendered && !holding) {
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
      playhead.read().rate !== 0 ||
      holding
    );
  });

  const renderPaused = () => {
    renderRequest += 1;
    fillLoop.start();
  };
  const retryWake = createRetryWake({
    canRender: () => mounted && !playing,
    nextRetryAt: recording.nextRetryAt,
    render: renderPaused,
  });

  dataPort.bindHandlers({
    mount: async (message) => {
      retryWake.cancel();
      const pages = createTrackPages(message.lead);
      lead = { pages, source: toPlainSource(message.lead.frameCount, pages) };
      viewJump.forget();
      recording.clear();
      recording.setTakes(message);
      recordingPitch.clear();
      recordingPitch.setTakes(message);
      await render();
    },
    putPage: (message) => {
      const { key, index, samples, requestId } = message;
      const trackKey = key === spectrogramLeadKey ? 'lead' : 'recording';
      const tracked =
        trackKey === 'recording' &&
        recordingPitch.put(key, index, samples, requestId);
      const range =
        trackKey === 'lead'
          ? lead?.pages.put(index, samples)
          : recording.put(key, index, samples, requestId);
      if (range) {
        processor.invalidateSamples([{ trackKey, ...range }]);
      } else if (tracked) {
        return;
      }
      if (!playing) {
        renderPaused();
        retryWake.schedule();
      }
    },
    pageFailed: (message) => {
      recordingPitch.fail(message.key, message.index, message.requestId);
      if (recording.fail(message.key, message.index, message.requestId)) {
        retryWake.failed();
      }
    },
    unmount: async () => {
      retryWake.cancel();
      lead = undefined;
      viewJump.forget();
      recording.clear();
      recordingPitch.clear();
      setStatus('pending');
      await render();
    },
    setTakes: (message) => {
      recording.setTakes(message);
      recordingPitch.setTakes(message);
      if (!playing) {
        renderPaused();
        retryWake.schedule();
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
      mounted = true;
      awakeThread.setActive(true);
      try {
        trackProgress = message.trackProgress;
        viewWindow.remember(message.config);
        viewJump.forget();
        processor.dispose();
        processor = createProcessor();
        processor.updateConfig(message.config);
        await render();
        if (playing) {
          renderLoop.start();
        } else if (processor.hasPendingWork()) {
          fillLoop.start();
        }
        retryWake.schedule();
      } catch (error) {
        console.error('Failed to render spectrogram', error);
        setStatus('error');
      }
    },
    unmount: () => {
      mounted = false;
      retryWake.cancel();
      awakeThread.setActive(false);
      renderLoop.stop();
      fillLoop.stop();
      viewJump.forget();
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
        retryWake.cancel();
        renderLoop.start();
        return;
      }
      renderLoop.stop();
      renderPaused();
      retryWake.schedule();
    },
    awaitStop: playhead.awaitStop,
    followGap: playhead.followGap,
    updateConfig: (message) => {
      viewWindow.remember(message.patch);
      processor.updateConfig(viewWindow.filter(message.patch));
      if (!playing) {
        renderPaused();
      }
    },
    readRecordingPitch: async (message) => {
      const line = mounted ? await recordingPitch.read(frameCount) : undefined;
      port.methods.recordingPitchRead({ ...message, line });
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
  });
};
