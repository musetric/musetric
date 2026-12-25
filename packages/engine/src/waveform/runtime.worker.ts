import {
  type StemType,
  stemTypes,
  type WaveformColors,
  type WaveformSpan,
} from '@musetric/audio/es';
import {
  createWaveformProcessor,
  type WaveformPart,
  type WaveformProcessor,
} from '@musetric/audio/waveform';
import { type ViewSize, waveformVisualPeakCeilingDb } from '@musetric/utils';
import { type MessagePortLike } from '@musetric/utils/cross/messagePort';
import { setOffscreenCanvasSize } from '@musetric/utils/cross/offscreenCanvas';
import {
  getMasterWave,
  getRecordingAudioWave,
} from '../audioRequest/audioRequest.worker.js';
import { createAwakeThread } from '../common/awakeThread.cross.js';
import {
  type waveformChannel,
  type WaveformOutboundMethods,
} from './protocol.cross.js';
import { createTryWave } from './tryWave.worker.js';

export type CreateWaveformRuntimeOptions = {
  port: ReturnType<typeof waveformChannel.inbound<MessagePortLike>>;
  keepAwake: boolean;
};

type RecordingPeakPatch = Parameters<
  WaveformOutboundMethods['applyRecordingPeakPatch']
>[0];

type WaveformItem = {
  canvas: OffscreenCanvas;
  processor: WaveformProcessor;
  wavePeaks?: Float32Array;
  projectId: number;
  recordingId?: number;
  frameCount: number;
  loading?: AbortController;
  patches?: RecordingPeakPatch[];
};

export const createWaveformRuntime = (
  options: CreateWaveformRuntimeOptions,
) => {
  const { port, keepAwake } = options;
  const awakeThread = createAwakeThread(keepAwake);

  const stemWaveformItems: Partial<Record<StemType, WaveformItem>> = {};
  let recordingWaveformItem: WaveformItem | undefined = undefined;
  let sourceGainDb = 0;
  let view: WaveformSpan | undefined = undefined;
  const tryWave = createTryWave();

  const followMounted = () => {
    awakeThread.setActive(
      recordingWaveformItem !== undefined ||
        stemTypes.some((stemType) => stemWaveformItems[stemType] !== undefined),
    );
  };

  const dbToGain = (db: number) => 10 ** (db / 20);
  const amplitudeToDb = (amplitude: number) => 20 * Math.log10(amplitude);

  const getWavePeaksMax = (wavePeaks: Float32Array): number => {
    let max = 0;
    for (let i = 0; i < wavePeaks.length; i += 1) {
      max = Math.max(max, Math.abs(wavePeaks[i]));
    }
    return max;
  };

  const getStemPeakMax = (): number => {
    let max = 0;
    for (const stemType of stemTypes) {
      const wavePeaks = stemWaveformItems[stemType]?.wavePeaks;
      if (wavePeaks) {
        max = Math.max(max, getWavePeaksMax(wavePeaks));
      }
    }
    return max;
  };

  const getLimitedSourceGainDb = (): number => {
    const peakMax = getStemPeakMax();
    if (peakMax <= 0) {
      return sourceGainDb;
    }
    return Math.min(
      sourceGainDb,
      waveformVisualPeakCeilingDb - amplitudeToDb(peakMax),
    );
  };

  const renderStemItem = (item: WaveformItem | undefined) => {
    if (item?.wavePeaks) {
      const { wavePeaks } = item;
      const gain = dbToGain(getLimitedSourceGainDb());
      item.processor.render([{ wavePeaks, gain }], view);
    }
  };

  const renderRecording = () => {
    const parts: WaveformPart[] = [];
    if (recordingWaveformItem?.wavePeaks) {
      parts.push({ wavePeaks: recordingWaveformItem.wavePeaks });
    }
    const sung = tryWave.read();
    if (sung) {
      parts.push(sung);
    }
    recordingWaveformItem?.processor.render(parts, view);
  };

  const renderStemItems = () => {
    for (const stemType of stemTypes) {
      renderStemItem(stemWaveformItems[stemType]);
    }
  };

  const renderAll = () => {
    renderStemItems();
    renderRecording();
  };

  const startLoading = (item: WaveformItem): AbortSignal => {
    item.loading?.abort();
    item.loading = new AbortController();
    return item.loading.signal;
  };

  const giveUp = (item: WaveformItem | undefined) => {
    item?.loading?.abort();
  };

  const loadStem = async (
    stemType: StemType,
    item: WaveformItem,
    failure: string,
  ): Promise<void> => {
    const signal = startLoading(item);
    try {
      const wavePeaks = await getMasterWave(item.projectId, stemType, signal);
      if (signal.aborted) {
        return;
      }
      item.wavePeaks = wavePeaks;
      renderStemItems();
      port.methods.setStemState({ stemType, status: 'success' });
    } catch (error) {
      if (signal.aborted) {
        return;
      }
      console.error(failure, error);
      port.methods.setStemState({ stemType, status: 'error' });
    }
  };

  const applyPatch = (wavePeaks: Float32Array, patch: RecordingPeakPatch) => {
    wavePeaks.set(patch.peaks, patch.startPeakIndex * 2);
  };

  const loadRecording = async (
    item: WaveformItem,
    failure: string,
  ): Promise<void> => {
    const { recordingId } = item;
    if (recordingId === undefined) {
      giveUp(item);
      item.patches = undefined;
      renderRecording();
      port.methods.setRecordingState({ status: 'success' });
      return;
    }
    const signal = startLoading(item);
    const patches = item.patches ?? [];
    item.patches = patches;
    try {
      const wavePeaks = await getRecordingAudioWave(
        item.projectId,
        recordingId,
        signal,
      );
      if (signal.aborted) {
        return;
      }
      for (const patch of patches) {
        applyPatch(wavePeaks, patch);
      }
      item.patches = undefined;
      item.wavePeaks = wavePeaks;
      tryWave.forgetInserted();
      renderRecording();
      port.methods.setRecordingState({ status: 'success' });
    } catch (error) {
      if (signal.aborted) {
        return;
      }
      item.patches = undefined;
      console.error(failure, error);
      port.methods.setRecordingState({ status: 'error' });
    }
  };

  type CreateWaveformItemMessage = {
    canvas: OffscreenCanvas;
    colors: WaveformColors;
    viewSize: ViewSize;
    projectId: number;
    frameCount: number;
  };

  const createWaveformItem = (
    message: CreateWaveformItemMessage,
  ): WaveformItem => {
    setOffscreenCanvasSize(message.canvas, message.viewSize);
    message.canvas.oncontextrestored = renderAll;
    return {
      canvas: message.canvas,
      processor: createWaveformProcessor(message.canvas, message.colors),
      projectId: message.projectId,
      frameCount: message.frameCount,
    };
  };

  port.bindHandlers({
    mountStem: (message) => {
      const { stemType } = message;
      try {
        const item = createWaveformItem(message);
        giveUp(stemWaveformItems[stemType]);
        stemWaveformItems[stemType] = item;
        followMounted();
        void loadStem(stemType, item, 'Failed to load project waveform');
      } catch (error) {
        console.error('Failed to load project waveform', error);
        port.methods.setStemState({ stemType, status: 'error' });
      }
    },
    mountRecording: (message) => {
      try {
        const item: WaveformItem = {
          ...createWaveformItem(message),
          recordingId: message.recordingId,
        };
        giveUp(recordingWaveformItem);
        recordingWaveformItem = item;
        followMounted();
        void loadRecording(item, 'Failed to load recording waveform');
      } catch (error) {
        console.error('Failed to load recording waveform', error);
        port.methods.setRecordingState({ status: 'error' });
      }
    },
    unmountStem: (message) => {
      giveUp(stemWaveformItems[message.stemType]);
      stemWaveformItems[message.stemType] = undefined;
      followMounted();
    },
    unmountRecording: () => {
      giveUp(recordingWaveformItem);
      recordingWaveformItem = undefined;
      followMounted();
    },
    setColors: (message) => {
      for (const stemType of stemTypes) {
        stemWaveformItems[stemType]?.processor.setColors(message.colors);
      }
      recordingWaveformItem?.processor.setColors(message.colors);
      renderAll();
    },
    setSourceGainDb: (message) => {
      sourceGainDb = message.gainDb;
      renderStemItems();
    },
    setView: (message) => {
      ({ view } = message);
      renderAll();
    },
    resizeStem: (message) => {
      const item = stemWaveformItems[message.stemType];
      if (!item) {
        return;
      }

      setOffscreenCanvasSize(item.canvas, message.viewSize);
      renderStemItem(item);
    },
    resizeRecording: (message) => {
      const item = recordingWaveformItem;
      if (!item) {
        return;
      }

      setOffscreenCanvasSize(item.canvas, message.viewSize);
      renderRecording();
    },
    refreshStem: (message) => {
      const { stemType } = message;
      const item = stemWaveformItems[stemType];
      if (!item) {
        port.methods.setStemState({ stemType, status: 'success' });
        return;
      }
      void loadStem(stemType, item, 'Failed to refresh project waveform');
    },
    refreshRecording: () => {
      const item = recordingWaveformItem;
      if (!item) {
        port.methods.setRecordingState({ status: 'success' });
        return;
      }
      void loadRecording(item, 'Failed to refresh recording waveform');
    },
    setRecording: (message) => {
      const item = recordingWaveformItem;
      if (!item || item.recordingId === message.recordingId) {
        return;
      }
      item.recordingId = message.recordingId;
      item.wavePeaks = undefined;
      item.patches = undefined;
      void loadRecording(item, 'Failed to refresh recording waveform');
    },
    applyRecordingPeakPatch: (message) => {
      const item = recordingWaveformItem;
      if (!item || item.recordingId !== message.recordingId) {
        return;
      }
      item.patches?.push(message);
      if (!item.wavePeaks) {
        return;
      }
      applyPatch(item.wavePeaks, message);
      renderRecording();
    },
    drawTry: (message) => {
      tryWave.draw(message);
      renderRecording();
    },
    hideTry: (message) => {
      if (message.inserted && recordingWaveformItem) {
        tryWave.markInserted(message.tryId);
        void loadRecording(
          recordingWaveformItem,
          'Failed to refresh recording waveform',
        );
        return;
      }
      tryWave.hide(message.tryId);
      renderRecording();
    },
    redraw: renderAll,
  });
};
