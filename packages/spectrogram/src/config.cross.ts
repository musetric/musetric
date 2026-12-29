import { type FourierMode, type WindowFunctionName } from '@musetric/fft';
import { createObjectKeys, type ViewSize } from '@musetric/utils';
import { type SpectrogramColors } from './common/colors.es.js';
import { extractConfig } from './common/config.es.js';

export const allTrackKeys = ['lead', 'recording'] as const;
export type TrackKey = (typeof allTrackKeys)[number];

export const mapTrackKeys = <Value>(
  fn: (key: TrackKey, index: number) => Value,
): Record<TrackKey, Value> => {
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
  const result = {} as Record<TrackKey, Value>;
  allTrackKeys.forEach((key, index) => {
    result[key] = fn(key, index);
  });
  return result;
};

export type SpectrogramExpandedLane = TrackKey | 'none';

export type SpectrogramZeroPaddingFactor = 1 | 2 | 4;

export type SpectrogramShownTo = 'end' | 'playhead' | 'litStart';

export type SpectrogramLaneConfig = {
  showSpectrogram: boolean;
  showFundamental: boolean;
  showNotes: boolean;
  lineWidthCents: number;
  shownTo: SpectrogramShownTo;
  gainDb: number;
  voiceDb?: number;
  sourceStretch: number;
  transposeSemitones: number;
};

export type SpectrogramSpectralBand = {
  label: string;
  windowSize: number;
  minFrequency: number;
  fullMinFrequency: number;
  fullMaxFrequency: number;
  maxFrequency: number;
};

export type SpectrogramVisualConfig = {
  gateFloorDb: number;
  gateRangeDb: number;
  frequencyTiltSlope: number;
  frequencyTiltMinGain: number;
  frequencyTiltMaxGain: number;
  displayGamma: number;
};

export type SpectrogramComparison = {
  reference: TrackKey;
  target: TrackKey;
  matchThresholdCents: number;
  matchThresholdSeconds: number;
  closeThresholdCents: number;
  missThresholdCents: number;
  colorWindowLeftSeconds: number;
  colorWindowRightSeconds: number;
  colorFalloffSigmaSeconds: number;
};

export type SpectrogramLitSpan = {
  fromFrame: number;
  toFrame: number;
};

export type SpectrogramConfig = {
  canvas: OffscreenCanvas;
  fourierMode: FourierMode;
  windowSize: number;
  sampleRate: number;
  visibleTime: number;
  playheadRatio: number;
  zeroPaddingFactor: SpectrogramZeroPaddingFactor;
  spectralBands: SpectrogramSpectralBand[];
  windowName: WindowFunctionName;
  minDecibel: number;
  visual: SpectrogramVisualConfig;
  minFrequency: number;
  maxFrequency: number;
  viewSize: ViewSize;
  colors: SpectrogramColors;
  lanes: Record<TrackKey, SpectrogramLaneConfig>;
  expandedLane: SpectrogramExpandedLane;
  comparison: SpectrogramComparison;
  litSpan: SpectrogramLitSpan;
};
export const allSpectrogramConfigKeys = createObjectKeys<SpectrogramConfig>()([
  'canvas',
  'fourierMode',
  'windowSize',
  'sampleRate',
  'visibleTime',
  'playheadRatio',
  'zeroPaddingFactor',
  'spectralBands',
  'windowName',
  'minDecibel',
  'visual',
  'minFrequency',
  'maxFrequency',
  'viewSize',
  'colors',
  'lanes',
  'expandedLane',
  'comparison',
  'litSpan',
]);

export const extractSpectrogramConfig = (config: Partial<SpectrogramConfig>) =>
  extractConfig<SpectrogramConfig>(config, allSpectrogramConfigKeys);

const isFundamentalShown = (lane: SpectrogramLaneConfig): boolean =>
  lane.showFundamental || lane.showNotes;

export const isFundamentalNeeded = (
  config: Pick<SpectrogramConfig, 'lanes' | 'comparison'>,
  key: TrackKey,
  hasTrack: (track: TrackKey) => boolean = () => true,
): boolean =>
  isFundamentalShown(config.lanes[key]) ||
  (key === config.comparison.reference &&
    hasTrack(config.comparison.target) &&
    isFundamentalShown(config.lanes[config.comparison.target]));

const isConfigComplete = (
  config: Partial<SpectrogramConfig>,
): config is SpectrogramConfig =>
  allSpectrogramConfigKeys.every((key) => config[key] !== undefined);

export const buildSpectrogramConfig = (
  base?: SpectrogramConfig,
  draft?: Partial<SpectrogramConfig>,
) => {
  if (!draft) {
    return base;
  }

  if (!base) {
    if (!isConfigComplete(draft)) {
      return undefined;
    }
    return draft;
  }

  return {
    ...base,
    ...draft,
  };
};
