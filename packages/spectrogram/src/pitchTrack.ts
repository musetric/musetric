import { type SpectrogramSourceInput } from './common/source.js';
import { type SpectrogramConfig } from './config.cross.js';
import { defaultSpectrogramConfig } from './defaultConfig.cross.js';
import { createPitchSettings } from './fundamentalFrequency/settings.es.js';
import {
  type PitchFrames,
  type PitchTrack,
  type PitchTracker,
} from './pitchLine.js';
import {
  createSpectrogramProcessor,
  type SpectrogramProcessor,
} from './processor.js';

const { sampleRate } = defaultSpectrogramConfig;
const { hop } = createPitchSettings(sampleRate);
const defaultColumns = 4096;

const renderUntilComplete = async (
  processor: SpectrogramProcessor,
  source: SpectrogramSourceInput,
  progress: number,
): Promise<void> => {
  await processor.render({ lead: source }, progress);
  while (processor.hasPendingWork()) {
    await processor.render({ lead: source }, progress);
  }
};

const countSongFrames = (source: SpectrogramSourceInput): number =>
  source instanceof Float32Array ? source.length : source.songLength;

export type PitchTrackerOptions = {
  device: GPUDevice;
  columns?: number;
  windowSize?: number;
  zeroPaddingFactor?: SpectrogramConfig['zeroPaddingFactor'];
};

export const createPitchTracker = (
  options: PitchTrackerOptions,
): PitchTracker => {
  const { device, columns = defaultColumns } = options;
  const createLanes = (voiceDb?: number): SpectrogramConfig['lanes'] => ({
    lead: {
      ...defaultSpectrogramConfig.lanes.lead,
      showSpectrogram: false,
      showFundamental: true,
      showNotes: false,
      voiceDb,
    },
    recording: {
      ...defaultSpectrogramConfig.lanes.recording,
      showSpectrogram: false,
      showFundamental: false,
      showNotes: false,
    },
  });
  const processor = createSpectrogramProcessor({
    device,
    config: {
      ...defaultSpectrogramConfig,
      canvas: new OffscreenCanvas(columns, 8),
      viewSize: { width: columns, height: 8 },
      visibleTime: (hop * (columns - 1)) / sampleRate,
      playheadRatio: 0,
      windowSize: options.windowSize ?? defaultSpectrogramConfig.windowSize,
      zeroPaddingFactor:
        options.zeroPaddingFactor ?? defaultSpectrogramConfig.zeroPaddingFactor,
      lanes: createLanes(),
    },
  });

  return {
    track: async (source, frames) => {
      const { firstFrame } = frames;
      processor.updateConfig({ lanes: createLanes(frames.voiceDb) });
      const values = new Float32Array(Math.max(0, frames.frameCount));
      const confidence = new Float32Array(values.length);
      const songFrameCount = countSongFrames(source);
      for (let offset = 0; offset < values.length; offset += columns) {
        const baseColumn = firstFrame + offset;
        await renderUntilComplete(
          processor,
          source,
          (baseColumn * hop) / songFrameCount,
        );
        const read = await processor.readFundamentalFrames(
          'lead',
          baseColumn,
          columns,
        );
        if (!read) {
          throw new Error('the fundamental frames were not rendered');
        }
        const count = Math.min(columns, values.length - offset);
        values.set(read.values.subarray(0, count), offset);
        confidence.set(read.confidence.subarray(0, count), offset);
      }
      return { hopSeconds: hop / sampleRate, firstFrame, values, confidence };
    },
    dispose: processor.dispose,
  };
};

export type PitchTrackOptions = PitchTrackerOptions &
  Partial<PitchFrames> & {
    samples: Float32Array;
  };

export const trackPitch = async (
  options: PitchTrackOptions,
): Promise<PitchTrack> => {
  const { samples, firstFrame = 0 } = options;
  const tracker = createPitchTracker(options);
  try {
    return await tracker.track(samples, {
      firstFrame,
      voiceDb: options.voiceDb,
      frameCount:
        options.frameCount ?? Math.floor(samples.length / hop) - firstFrame,
    });
  } finally {
    tracker.dispose();
  }
};
