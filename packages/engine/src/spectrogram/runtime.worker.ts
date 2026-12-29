import { type SpectrogramSource } from '@musetric/spectrogram';
import {
  createPitchTracker,
  createSpectrogramProcessor,
  getGpuDevice,
} from '@musetric/spectrogram/gpu';
import { createAnimationFrameLoop } from '@musetric/utils/cross/animationFrameLoop';
import { createAwakeThread } from '../common/awakeThread.cross.js';
import { type PageTime } from '../common/pageTime.worker.js';
import {
  createPitchAxisReader,
  type PitchAxisReader,
  toFrequencyRange,
} from '../pitchAxis/axis.cross.js';
import { type Playhead } from '../player/playhead.cross.js';
import { type PageFrames } from './pageFrames.worker.js';
import { createPictureFrames } from './pictureFrames.worker.js';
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
import { createRenderMetrics } from './renderMetrics.worker.js';
import { createRetryWake } from './retryWake.worker.js';
import { createSingerPitch } from './singerPitch.worker.js';
import { createStatusReport } from './statusReport.worker.js';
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
  pageTime: PageTime;
  sampleRate: number;
  profiling?: boolean;
  keepAwake: boolean;
  pageFrames?: PageFrames;
  onRendered?: RenderListener;
};

export const createSpectrogramRuntime = async (
  options: CreateSpectrogramRuntimeOptions,
) => {
  const { port, dataPort, playhead, pageTime, sampleRate } = options;
  const { profiling, keepAwake, pageFrames, onRendered } = options;

  const setStatus = createStatusReport(port.methods.setState);

  const device = await getGpuDevice(profiling);
  void device.lost.then(() => {
    setStatus('lost');
  });
  const awakeThread = createAwakeThread(keepAwake);

  const metrics = createRenderMetrics(profiling === true);
  const frames = createPictureFrames(port.methods.pictureDrawn);

  const createProcessor = () =>
    createSpectrogramProcessor({
      device,
      framesInFlight: 2,
      onMetrics: metrics.onMetrics,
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
  let pitchAxis: PitchAxisReader | undefined = undefined;
  const singerPitch = createSingerPitch(sampleRate, port.methods.singerHeard);

  const recordingPitch = createRecordingPitch({
    createTracker: () =>
      createPitchTracker({ device, columns: trackedColumns }),
    requestPages: dataPort.methods.requestPages,
    setPieces: port.methods.setRecordingPieces,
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
    const epochMs = pageTime.now();
    if (lead) {
      recording.prepare(viewWindow.span(frameIndex), epochMs);
    }
    viewWindow.keepLoopStart(lead?.pages, recording);
    holding = holdsJump(frameIndex);
    if (holding) {
      requestPages();
      return;
    }
    const samples = lead
      ? { lead: lead.source, recording: recording.get(lead.source.length) }
      : {};
    const view = viewWindow.view(frameIndex);
    if (view) {
      processor.updateConfig(view);
    }
    if (pitchAxis) {
      const seconds = frameIndex / sampleRate;
      const span = pitchAxis.read({ seconds, epochMs, playing });
      processor.updateConfig(toFrequencyRange(span));
    }
    const liveEnd = recording.liveEnd();
    processor.updateConfig(viewWindow.lanes(liveEnd !== undefined));
    const written = liveEnd === undefined ? {} : { recording: liveEnd };
    const ok = await frames.follow(
      processor.render(samples, trackProgress, written),
      trackProgress,
    );
    requestPages();
    if (!ok || !lead) {
      return;
    }
    viewJump.drawn();
    setStatus('success');
    if (playing && samples.recording) {
      const sung = { source: samples.recording, frameIndex, liveEnd };
      void singerPitch.follow({ ...sung, processor, recording });
    }
  };

  const renderFromPlayhead = async () => {
    frames.ask();
    if (rendering) {
      return;
    }
    rendering = true;
    try {
      if (frameCount > 0) {
        const place = playhead.readFrameIndex() / frameCount;
        trackProgress = Math.min(1, Math.max(0, place));
      }
      const startedAt = pageTime.now();
      const writtenEnd = recording.liveEnd();
      metrics.forget();
      await render();
      if (onRendered && !holding) {
        await onRendered({
          processor,
          device,
          metrics: metrics.last(),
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

  const renderLoop = createAnimationFrameLoop(renderFromPlayhead, pageFrames);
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
      pitchAxis?.isMoving(pageTime.now()) === true ||
      recording.isGliding() ||
      holding
    );
  });

  const renderPaused = () => {
    renderRequest += 1;
    fillLoop.start();
  };
  const renderIfPaused = () => {
    if (!playing) {
      renderPaused();
    }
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
      renderIfPaused();
      retryWake.schedule();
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
      renderIfPaused();
      retryWake.schedule();
    },
    setLiveVoice: recording.setLiveVoice,
    writeLiveTake: (message) => {
      const range = recording.writeLiveTake(message.offset, message.samples);
      if (!range) {
        return;
      }
      processor.invalidateSamples([{ trackKey: 'recording', ...range }]);
      renderIfPaused();
    },
  });

  port.bindHandlers({
    tellPageTime: pageTime.tell,
    connectPlayhead: (message) => {
      playhead.connect(message.playheadPort);
    },
    mount: async (message) => {
      mounted = true;
      awakeThread.setActive(true);
      try {
        trackProgress = message.trackProgress;
        pitchAxis = createPitchAxisReader(message.axis, message.opening);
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
      renderIfPaused();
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
    pageFrame: () => pageFrames?.arrive(),
    awaitStop: playhead.awaitStop,
    followGap: playhead.followGap,
    updateConfig: (message) => {
      viewWindow.remember(message.patch);
      processor.updateConfig(viewWindow.filter(message.patch));
      renderIfPaused();
    },
    readRecordingPitch: (message) => {
      void recordingPitch.read(lead?.source.length ?? 0).then((line) => {
        port.methods.recordingPitchRead({ ...message, line });
      });
    },
    setPitchAxis: (message) => {
      pitchAxis?.setAxis(message.axis);
      renderIfPaused();
    },
    setPitchOpening: (message) => {
      pitchAxis?.setOpening(message.opening);
      renderIfPaused();
    },
    setViewWindow: (message) => {
      const restore = viewWindow.set(message.window);
      if (restore) {
        processor.updateConfig(restore);
      }
      renderIfPaused();
    },
  });
};
