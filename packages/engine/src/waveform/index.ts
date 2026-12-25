import { type StemType, type WaveformSpan } from '@musetric/audio/es';
import {
  type ControlledPromise,
  createControlledPromise,
  sourceTargetLufs,
} from '@musetric/utils';
import {
  getCanvasSize,
  resizeCanvas,
  subscribeResizeObserver,
} from '@musetric/utils/dom';
import { type Store } from '../common/store.js';
import { isWebKit } from '../common/webKit.js';
import { type EngineStoreState } from '../ownState.js';
import { type TryWave } from '../project/protocol.cross.js';
import { type EngineTrackKey, getActiveRecording } from '../state.js';
import { waveformChannel } from './protocol.cross.js';
import { createSecondPicture } from './secondPicture.js';
import waveformWorkerUrl from './waveform.worker.ts?worker&url';

const getWaveformSourceGainDb = (sourceGainDb: number) =>
  sourceGainDb - sourceTargetLufs;

type Unmount = () => void;

export type EngineWaveform = {
  port: ReturnType<typeof waveformChannel.outbound<Worker>>;
  boot: () => Promise<void>;
  mountStem: (options: {
    projectId: number;
    stemType: StemType;
    canvas: HTMLCanvasElement;
  }) => Unmount;
  mountRecording: (options: {
    projectId: number;
    canvas: HTMLCanvasElement;
  }) => Unmount;
  setView: (view: WaveformSpan) => void;
  refreshStem: (stemType: StemType) => void;
  refreshRecording: () => void;
  applyRecordingPeakPatch: (message: {
    recordingId: number;
    startPeakIndex: number;
    peaks: Float32Array<ArrayBuffer>;
  }) => void;
  drawTry: (wave: TryWave) => void;
  hideTry: (message: { tryId: string; inserted: boolean }) => void;
};

export const createEngineWaveform = (
  store: Store<EngineStoreState>,
): EngineWaveform => {
  const worker = new Worker(waveformWorkerUrl, { type: 'module' });
  const port = waveformChannel.outbound(worker);
  const bootPromise: ControlledPromise<void> = createControlledPromise<void>();

  const secondPicture = createSecondPicture(() => {
    port.methods.redraw();
  });
  const newTracks = new Set<EngineTrackKey>();
  const setStatus = (track: EngineTrackKey, status: 'error' | 'success') => {
    store.update((state) => {
      state.statuses.waveform[track] = status;
    });
    if (status === 'success' && newTracks.delete(track)) {
      secondPicture.ask();
    }
  };

  port.instance.onerror = () => {
    store.update((state) => {
      state.statuses.waveform = {
        lead: 'error',
        backing: 'error',
        instrumental: 'error',
        recording: 'error',
      };
    });
  };

  port.bindHandlers({
    booted: () => {
      bootPromise.resolve();
    },
    setStemState: (message) => {
      setStatus(message.stemType, message.status);
    },
    setRecordingState: (message) => {
      setStatus('recording', message.status);
    },
  });

  store.subscribe(
    (state) => state.colors,
    (colors) => {
      port.methods.setColors({
        colors,
      });
    },
  );
  store.subscribe(
    (state) => state.statuses.spectrogram === 'lost',
    () => {
      port.methods.redraw();
    },
  );
  store.subscribe(
    (state) => state.sourceGainDb,
    (gainDb) => {
      port.methods.setSourceGainDb({
        gainDb: getWaveformSourceGainDb(gainDb),
      });
    },
  );
  store.subscribe(
    (state) => getActiveRecording(state)?.id,
    (recordingId) => {
      port.methods.setRecording({ recordingId });
    },
  );

  return {
    port,
    boot: async () => {
      port.methods.boot({ keepAwake: isWebKit() });

      return bootPromise.promise;
    },
    mountStem: (options) => {
      const { projectId, stemType, canvas } = options;

      resizeCanvas(canvas);
      const viewSize = getCanvasSize(canvas);
      const offscreenCanvas = canvas.transferControlToOffscreen();

      port.methods.setSourceGainDb({
        gainDb: getWaveformSourceGainDb(store.get().sourceGainDb),
      });
      newTracks.add(stemType);
      port.methods.mountStem({
        projectId,
        stemType,
        canvas: offscreenCanvas,
        colors: store.get().colors,
        viewSize,
        frameCount: store.get().frameCount ?? 0,
      });

      const unsubscribeResizeObserver = subscribeResizeObserver(canvas, () => {
        port.methods.resizeStem({
          stemType,
          viewSize: getCanvasSize(canvas),
        });
      });

      return () => {
        unsubscribeResizeObserver();
        port.methods.unmountStem({
          stemType,
        });
        store.update((state) => {
          state.statuses.waveform[stemType] = 'pending';
        });
      };
    },
    mountRecording: (options) => {
      const { projectId, canvas } = options;

      resizeCanvas(canvas);
      const viewSize = getCanvasSize(canvas);
      const offscreenCanvas = canvas.transferControlToOffscreen();

      newTracks.add('recording');
      port.methods.mountRecording({
        projectId,
        recordingId: getActiveRecording(store.get())?.id,
        canvas: offscreenCanvas,
        colors: store.get().colors,
        viewSize,
        frameCount: store.get().frameCount ?? 0,
      });

      const unsubscribeResizeObserver = subscribeResizeObserver(canvas, () => {
        port.methods.resizeRecording({
          viewSize: getCanvasSize(canvas),
        });
      });

      return () => {
        unsubscribeResizeObserver();
        port.methods.unmountRecording();
        store.update((state) => {
          state.statuses.waveform.recording = 'pending';
        });
      };
    },
    setView: (view) => {
      port.methods.setView({ view });
    },
    refreshStem: (stemType) => {
      port.methods.refreshStem({ stemType });
    },
    refreshRecording: () => {
      port.methods.refreshRecording();
    },
    applyRecordingPeakPatch: (message) => {
      port.methods.applyRecordingPeakPatch(message);
    },
    drawTry: (wave) => {
      const { frameCount } = store.get();
      if (frameCount) {
        port.methods.drawTry({
          tryId: wave.tryId,
          start: wave.startFrame / frameCount,
          pointLength: wave.pointFrameCount / frameCount,
          firstPoint: wave.firstPoint,
          peaks: wave.peaks,
        });
      }
    },
    hideTry: port.methods.hideTry,
  };
};
