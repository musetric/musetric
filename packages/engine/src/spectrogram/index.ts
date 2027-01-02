import {
  defaultSpectrogramConfig,
  type SpectrogramConfig,
  type SpectrogramShownTo,
} from '@musetric/spectrogram';
import {
  type ControlledPromise,
  createControlledPromise,
  nextNumber,
} from '@musetric/utils';
import { createAnimationFrameLoop } from '@musetric/utils/cross/animationFrameLoop';
import { getCanvasSize, subscribeResizeObserver } from '@musetric/utils/dom';
import { readEpochMs } from '../common/epochTime.cross.js';
import { type Store } from '../common/store.js';
import { isWebKit } from '../common/webKit.js';
import { type EngineStoreState } from '../ownState.js';
import { type SungPitch } from '../pitchAxis/axis.cross.js';
import { type EnginePosition } from '../player/position.js';
import { type EngineSeeks } from '../player/seeks.js';
import {
  getNoteShiftSemitones,
  getTrackProgress,
  isPlaying,
  isRecording,
} from '../state.js';
import { type EngineView } from '../view.js';
import { type PictureFrames } from './pictureFrames.cross.js';
import { spectrogramChannel } from './protocol.cross.js';
import spectrogramWorkerUrl from './spectrogram.worker.ts?worker&url';

const getRecordingEnd = (
  state: Pick<EngineStoreState, 'transport' | 'loopTryPhase'>,
): SpectrogramShownTo => {
  if (!isRecording(state)) {
    return 'end';
  }
  return state.loopTryPhase === undefined ? 'playhead' : 'litStart';
};

type Unmount = () => void;

export type EngineSpectrogram = {
  port: ReturnType<typeof spectrogramChannel.outbound<Worker>>;
  projectPort: MessagePort;
  boot: () => Promise<void>;
  connectPlayhead: (playheadPort: MessagePort) => void;
  listenToSinger: (listener: (sung: SungPitch) => void) => void;
  listenToFrames: (listener: (frames: PictureFrames) => void) => void;
  mount: (
    canvas: HTMLCanvasElement,
    config: Partial<SpectrogramConfig>,
  ) => Unmount;
  setConfig: (patch: Partial<SpectrogramConfig>) => void;
  readRecordingPitch: () => Promise<Float32Array | undefined>;
};

export type CreateEngineSpectrogramOptions = {
  store: Store<EngineStoreState>;
  sampleRate: number;
  position: EnginePosition;
  seeks: EngineSeeks;
  view: Pick<EngineView, 'pitchAxis' | 'setPictureHeight'>;
};

export const createEngineSpectrogram = (
  options: CreateEngineSpectrogramOptions,
): EngineSpectrogram => {
  const { store, sampleRate, position, seeks } = options;
  const { pitchAxis, setPictureHeight } = options.view;
  const worker = new Worker(spectrogramWorkerUrl, { type: 'module' });
  const port = spectrogramChannel.outbound(worker);
  const projectChannel = new MessageChannel();
  const bootPromise: ControlledPromise<void> = createControlledPromise<void>();
  const pitchReads = new Map<
    number,
    ControlledPromise<Float32Array | undefined>
  >();
  let lastPitchRead = 0;
  const singerListeners: ((sung: SungPitch) => void)[] = [];
  const frameListeners: ((frames: PictureFrames) => void)[] = [];
  const followPage = isWebKit();
  let mounted = false;
  let booted = false;
  const sendPageVisible = () => {
    if (!booted) {
      return;
    }
    port.methods.setPageVisible({
      visible: document.visibilityState === 'visible',
    });
  };
  document.addEventListener('visibilitychange', sendPageVisible);
  const pageFrames = createAnimationFrameLoop(() => {
    port.methods.pageFrame();
  });
  const sendPageFrames = () => {
    if (followPage && mounted && isPlaying(store.get())) {
      pageFrames.start();
    } else {
      pageFrames.stop();
    }
  };
  const failBoot = () => {
    bootPromise.reject(new Error("The spectrogram's worker did not boot"));
  };
  const endPitchReads = () => {
    for (const read of pitchReads.values()) {
      read.resolve(undefined);
    }
    pitchReads.clear();
  };
  port.instance.onerror = () => {
    failBoot();
    store.update((state) => {
      state.statuses.spectrogram = 'error';
    });
  };

  port.bindHandlers({
    askPageTime: (message) => {
      port.methods.tellPageTime({
        askedAt: message.askedAt,
        pageMs: readEpochMs(),
      });
    },
    booted: () => {
      bootPromise.resolve();
    },
    setState: (message) => {
      const { status } = message;
      if (status === 'error' || status === 'lost') {
        failBoot();
      }
      store.update((state) => {
        state.statuses.spectrogram = status;
      });
      if (status === 'lost') {
        booted = false;
        worker.terminate();
        endPitchReads();
      }
    },
    setRecordingPieces: (message) => {
      store.update((state) => {
        state.recordingPieces = message.pieces;
      });
    },
    recordingPitchRead: (message) => {
      pitchReads.get(message.requestId)?.resolve(message.line);
      pitchReads.delete(message.requestId);
    },
    singerHeard: (sung) => {
      for (const listener of singerListeners) {
        listener(sung);
      }
    },
    pictureDrawn: (frames) => {
      for (const listener of frameListeners) {
        listener(frames);
      }
    },
  });

  const sendTrackProgress = () => {
    const state = store.get();
    port.methods.setTrackProgress({
      trackProgress: getTrackProgress(position.read(), state.frameCount),
      revision: seeks.read().revision,
    });
  };
  const sendStoppedTrackProgress = () => {
    const spectrogramWorkerPollsPlayheadWhilePlaying = isPlaying(store.get());
    if (!spectrogramWorkerPollsPlayheadWhilePlaying) {
      sendTrackProgress();
    }
  };
  position.subscribe(sendStoppedTrackProgress);
  store.subscribe((state) => state.frameCount, sendStoppedTrackProgress);
  seeks.subscribe(sendTrackProgress);

  store.subscribe(isPlaying, (playing) => {
    port.methods.setPlaying({ playing });
    sendPageFrames();
  });

  store.subscribe(
    (state) => state.viewWindow,
    (window) => {
      port.methods.setViewWindow({ window });
    },
  );

  store.subscribe(
    (state) => state.range,
    (range = defaultSpectrogramConfig.litSpan) => {
      port.methods.updateConfig({ patch: { litSpan: range } });
    },
  );

  store.subscribe(
    (state) => state.frameCount,
    (frameCount) => {
      port.methods.setFrameCount({ frameCount: frameCount ?? 0 });
    },
  );

  store.subscribe(
    (state) => state.colors,
    (colors) => {
      port.methods.updateConfig({
        patch: { colors },
      });
    },
  );

  pitchAxis.subscribeAxis((axis) => {
    port.methods.setPitchAxis({ axis });
  });

  store.subscribe(
    (state) => state.voiceOpening,
    (opening) => {
      port.methods.setPitchOpening({ opening });
    },
  );

  return {
    port,
    projectPort: projectChannel.port1,
    boot: async () => {
      port.methods.boot({
        dataPort: projectChannel.port2,
        sampleRate,
        keepAwake: isWebKit(),
        followPage,
        visible: document.visibilityState === 'visible',
      });

      await bootPromise.promise;
      booted = true;
      sendPageVisible();
      port.methods.setFrameCount({ frameCount: store.get().frameCount ?? 0 });
    },
    connectPlayhead: (playheadPort) => {
      void bootPromise.promise.then(
        () => {
          port.methods.connectPlayhead({ playheadPort });
        },
        () => undefined,
      );
    },
    listenToSinger: (listener) => {
      singerListeners.push(listener);
    },
    listenToFrames: (listener) => {
      frameListeners.push(listener);
    },
    mount: (canvas, config) => {
      const viewSize = getCanvasSize(canvas);
      setPictureHeight(canvas.clientHeight);
      const offscreenCanvas = canvas.transferControlToOffscreen();
      const engineState = store.get();

      const buildLanes = (state: EngineStoreState) => {
        const notes = state.spectrogramView === 'notes';
        return {
          lead: {
            ...defaultSpectrogramConfig.lanes.lead,
            showSpectrogram: !notes,
            showFundamental: notes,
            showNotes: notes,
            gainDb: state.leadSpectrogramGainDb,
            transposeSemitones: getNoteShiftSemitones(state),
          },
          recording: {
            ...defaultSpectrogramConfig.lanes.recording,
            showSpectrogram: !notes,
            showFundamental: true,
            showNotes: notes,
            shownTo: getRecordingEnd(state),
            transposeSemitones: getNoteShiftSemitones(state),
          },
        };
      };
      const buildStateView = (state: EngineStoreState) => ({
        lanes: buildLanes(state),
        expandedLane: state.expandedSpectrumLane,
      });

      port.methods.setFrameCount({ frameCount: engineState.frameCount ?? 0 });
      port.methods.mount({
        config: {
          ...defaultSpectrogramConfig,
          ...config,
          canvas: offscreenCanvas,
          viewSize,
          colors: engineState.colors,
          sampleRate,
          litSpan: engineState.range ?? defaultSpectrogramConfig.litSpan,
          ...buildStateView(engineState),
        },
        axis: pitchAxis.readAxis(),
        opening: engineState.voiceOpening,
        trackProgress: getTrackProgress(
          position.read(),
          engineState.frameCount,
        ),
      });
      port.methods.setPlaying({ playing: isPlaying(engineState) });
      mounted = true;
      sendPageFrames();
      store.update((state) => {
        state.pictureOpen = true;
      });

      const unsubscribeResizeObserver = subscribeResizeObserver(canvas, () => {
        port.methods.updateConfig({
          patch: { viewSize: getCanvasSize(canvas) },
        });
        setPictureHeight(canvas.clientHeight);
      });

      const unsubscribeView = store.subscribe(
        (state) =>
          `${state.spectrogramView}:${state.expandedSpectrumLane}:${getRecordingEnd(state)}:${state.leadSpectrogramGainDb}:${state.transposeSemitones}:${state.voiceOctave}`,
        () => {
          port.methods.updateConfig({
            patch: buildStateView(store.get()),
          });
        },
      );

      return () => {
        unsubscribeView();
        unsubscribeResizeObserver();
        port.methods.unmount();
        mounted = false;
        sendPageFrames();
        store.update((state) => {
          state.pictureOpen = false;
          if (state.statuses.spectrogram !== 'lost') {
            state.statuses.spectrogram = 'pending';
          }
        });
      };
    },
    setConfig: (patch) => {
      port.methods.updateConfig({
        patch,
      });
    },
    readRecordingPitch: async () => {
      if (store.get().statuses.spectrogram === 'lost') {
        return undefined;
      }
      lastPitchRead = nextNumber(lastPitchRead);
      const read = createControlledPromise<Float32Array | undefined>();
      pitchReads.set(lastPitchRead, read);
      port.methods.readRecordingPitch({ requestId: lastPitchRead });
      return read.promise;
    },
  };
};
