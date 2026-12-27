import {
  markInvalidatedColumns,
  markShiftColumns,
  toColumnRanges,
} from '../common/columnRanges.js';
import {
  computeColumnPosition,
  floorMod,
  fullColumnRange,
  type SpectrogramColumnRange,
  type SpectrogramSampleRange,
} from '../common/extConfig.js';
import { type SpectrogramSampleInvalidation } from '../common/sampleInvalidations.js';
import { type SpectrogramSource } from '../common/source.js';
import {
  allTrackKeys,
  isFundamentalNeeded,
  mapTrackKeys,
  type SpectrogramConfig,
  type TrackKey,
} from '../config.cross.js';
import { type SpectrogramRuntime } from '../configurator.js';
import { type SpectrogramLaneWork } from '../lane/index.js';

const emptyInvalidations: readonly SpectrogramSampleInvalidation[] = [];

export type RenderResult = { ok: boolean };

const computeInvalidatingConfigKeys: readonly (keyof SpectrogramConfig)[] = [
  'fourierMode',
  'windowSize',
  'sampleRate',
  'visibleTime',
  'zeroPaddingFactor',
  'spectralBands',
  'windowName',
  'minDecibel',
  'visual',
  'viewSize',
];

const remapInvalidatingConfigKeys: readonly (keyof SpectrogramConfig)[] = [
  'minFrequency',
  'maxFrequency',
];

const isLaneComputeConfigEqual = (
  current: SpectrogramConfig['lanes'][TrackKey],
  next: SpectrogramConfig['lanes'][TrackKey],
): boolean =>
  current.showSpectrogram === next.showSpectrogram &&
  current.showFundamental === next.showFundamental &&
  current.showNotes === next.showNotes &&
  current.truncateAfterPlayhead === next.truncateAfterPlayhead &&
  current.gainDb === next.gainDb &&
  current.voiceDb === next.voiceDb &&
  current.transposeSemitones === next.transposeSemitones;

const isColorComputeConfigEqual = (
  current: SpectrogramConfig['comparison'],
  next: SpectrogramConfig['comparison'],
): boolean =>
  current.reference === next.reference &&
  current.target === next.target &&
  current.colorWindowLeftSeconds === next.colorWindowLeftSeconds &&
  current.colorWindowRightSeconds === next.colorWindowRightSeconds &&
  current.colorFalloffSigmaSeconds === next.colorFalloffSigmaSeconds;

export const hasVisibleWork = (work: SpectrogramLaneWork): boolean =>
  work.spectrogram || work.fundamental;

export type TrackResident = {
  valid: boolean;
  source: SpectrogramSource | undefined;
  sampleLength: number;
  shownStamp: number;
  baseColumn: number;
};

export const createTrackResidents = (): Record<TrackKey, TrackResident> =>
  mapTrackKeys(() => ({
    valid: false,
    source: undefined,
    sampleLength: 0,
    shownStamp: 0,
    baseColumn: 0,
  }));

export type TrackSources = Partial<Record<TrackKey, SpectrogramSource>>;

export const createTrackWork = (
  runtime: SpectrogramRuntime,
  samples: TrackSources,
): Record<TrackKey, SpectrogramLaneWork> =>
  mapTrackKeys((key) => {
    const lane = runtime.config.lanes[key];
    return {
      spectrogram: lane.showSpectrogram,
      fundamental: isFundamentalNeeded(
        runtime.config,
        key,
        (track) => samples[track] !== undefined,
      ),
    };
  });

const getTrackInvalidations = (
  invalidatedSamples: readonly SpectrogramSampleInvalidation[],
  trackKey: TrackKey,
): SpectrogramSampleRange[] =>
  invalidatedSamples
    .filter((invalidation) => invalidation.trackKey === trackKey)
    .map((invalidation) => ({
      frameIndex: invalidation.frameIndex,
      frameCount: invalidation.frameCount,
    }));

type ConfigInvalidationScope = 'all' | ReadonlySet<TrackKey>;

const isTrackConfigInvalidated = (
  scope: ConfigInvalidationScope,
  key: TrackKey,
): boolean => scope === 'all' || scope.has(key);

const getMaxAnalysisWindowSize = (
  runtime: SpectrogramRuntime,
  work: SpectrogramLaneWork,
): number => {
  const spectrogramWindowSize = work.spectrogram
    ? Math.max(
        runtime.config.windowSize,
        ...runtime.config.spectralBands.map((band) => band.windowSize),
      )
    : 0;
  const fundamentalWindowSize = work.fundamental
    ? runtime.config.windowSize
    : 0;
  return Math.max(spectrogramWindowSize, fundamentalWindowSize);
};

export const createConfigInvalidationScope = (
  current: SpectrogramRuntime['config'] | undefined,
  next: SpectrogramRuntime['config'],
): ConfigInvalidationScope => {
  if (!current) {
    return 'all';
  }

  for (const key of computeInvalidatingConfigKeys) {
    if (current[key] !== next[key]) {
      return 'all';
    }
  }
  if (!isColorComputeConfigEqual(current.comparison, next.comparison)) {
    return 'all';
  }

  const playheadMoved = current.playheadRatio !== next.playheadRatio;
  const changedTracks = new Set<TrackKey>();
  for (const key of allTrackKeys) {
    const lane = next.lanes[key];
    if (
      !isLaneComputeConfigEqual(current.lanes[key], lane) ||
      isFundamentalNeeded(current, key) !== isFundamentalNeeded(next, key) ||
      (playheadMoved && lane.truncateAfterPlayhead)
    ) {
      changedTracks.add(key);
    }
  }
  return changedTracks;
};

export const isRemapConfigInvalidated = (
  current: SpectrogramRuntime['config'] | undefined,
  next: SpectrogramRuntime['config'],
): boolean =>
  current !== undefined &&
  remapInvalidatingConfigKeys.some((key) => current[key] !== next[key]);

type CreateRenderPlansOptions = {
  columns: boolean[];
  configInvalidationScope: ConfigInvalidationScope;
  remapInvalidated: boolean;
  invalidatedSamples: readonly SpectrogramSampleInvalidation[];
  residents: Record<TrackKey, TrackResident>;
  runtime: SpectrogramRuntime;
  samples: TrackSources;
  trackProgress: number;
  work: Record<TrackKey, SpectrogramLaneWork>;
};

export type TrackRenderPlan = {
  present: boolean;
  clearMissing: boolean;
  remapAll: boolean;
  baseColumn: number;
  baseSlot: number;
  columnPhase: number;
  ranges: readonly SpectrogramColumnRange[];
  forceFullUpload: boolean;
  invalidations: readonly SpectrogramSampleRange[];
};

export const createRenderPlans = (
  options: CreateRenderPlansOptions,
): Record<TrackKey, TrackRenderPlan> => {
  const {
    columns,
    configInvalidationScope,
    remapInvalidated,
    invalidatedSamples,
    residents,
    runtime,
    samples,
    trackProgress,
    work,
  } = options;
  return mapTrackKeys<TrackRenderPlan>((key) => {
    const trackSamples = samples[key];
    const resident = residents[key];
    const present = trackSamples !== undefined;
    const { baseColumn, columnPhase } = present
      ? computeColumnPosition(
          runtime.config,
          trackProgress,
          trackSamples.songLength,
        )
      : { baseColumn: resident.baseColumn, columnPhase: 0 };
    const baseSlot = floorMod(baseColumn, runtime.config.windowCount);
    const invalidations = getTrackInvalidations(invalidatedSamples, key);
    const trackWork = work[key];
    const forceFullUpload =
      isTrackConfigInvalidated(configInvalidationScope, key) ||
      !resident.valid ||
      resident.source !== trackSamples ||
      resident.sampleLength !== (trackSamples?.length ?? 0);

    let ranges: readonly SpectrogramColumnRange[] = [];
    if (present && hasVisibleWork(trackWork)) {
      if (forceFullUpload) {
        ranges = [fullColumnRange(runtime.config, baseColumn)];
      } else {
        columns.fill(false);
        markShiftColumns(columns, baseColumn, resident.baseColumn);
        markInvalidatedColumns({
          columns,
          grid: runtime.config,
          baseColumn,
          analysisWindowSize: Math.ceil(
            getMaxAnalysisWindowSize(runtime, trackWork) * trackSamples.reach,
          ),
          invalidations,
        });
        ranges = toColumnRanges(runtime.config, baseColumn, columns);
      }
    }

    return {
      present,
      clearMissing: !present && resident.valid,
      remapAll:
        present &&
        (remapInvalidated ||
          resident.shownStamp !== trackSamples.readShownStamp()),
      baseColumn,
      baseSlot,
      columnPhase,
      ranges,
      forceFullUpload,
      invalidations,
    };
  });
};

export type WriteTrackSamplesOptions = {
  runtime: SpectrogramRuntime;
  samples: TrackSources;
  plans: Record<TrackKey, TrackRenderPlan>;
  work: Record<TrackKey, SpectrogramLaneWork>;
  trackProgress: number;
  recordedEnds: Partial<Record<TrackKey, number>> | undefined;
};

export const writeTrackSamples = (options: WriteTrackSamplesOptions): void => {
  const { runtime, samples, plans, work, trackProgress, recordedEnds } =
    options;
  for (const key of allTrackKeys) {
    const trackSamples = samples[key];
    const trackWork = work[key];
    const plan = plans[key];
    if (!trackSamples) {
      continue;
    }
    const { lane } = runtime.tracks[key];
    if (hasVisibleWork(trackWork)) {
      lane.writeColumnScales({
        source: trackSamples,
        baseColumn: plan.baseColumn,
        transposeSemitones: runtime.config.lanes[key].transposeSemitones,
      });
    }
    if (plan.ranges.length > 0 && trackWork.spectrogram) {
      lane.writeSamples({
        source: trackSamples,
        baseColumn: plan.baseColumn,
        playheadRatio: runtime.config.playheadRatio,
        work: trackWork,
        forceFullUpload: plan.forceFullUpload,
        invalidations: plan.invalidations,
      });
    }
    if (trackWork.fundamental) {
      lane.preparePitch({
        source: trackSamples,
        projection: { baseColumn: plan.baseColumn, baseSlot: plan.baseSlot },
        trackProgress,
        truncated: runtime.config.lanes[key].truncateAfterPlayhead,
        recordedEnd: recordedEnds?.[key],
        voiceDb: runtime.config.lanes[key].voiceDb,
        invalidations: plan.invalidations,
      });
    }
  }
};

export const hasPendingPitch = (
  runtime: SpectrogramRuntime,
  work: Record<TrackKey, SpectrogramLaneWork>,
): boolean =>
  allTrackKeys.some(
    (key) => work[key].fundamental && runtime.tracks[key].lane.pitchPending(),
  );

export const drainPendingInvalidations = (
  pending: readonly SpectrogramSampleInvalidation[],
  samples: TrackSources,
): readonly SpectrogramSampleInvalidation[] =>
  pending.length < 1
    ? emptyInvalidations
    : pending.filter(
        (invalidation) =>
          invalidation.frameCount > 0 &&
          samples[invalidation.trackKey] !== undefined,
      );

export const commitResidentPlans = (
  residents: Record<TrackKey, TrackResident>,
  samples: TrackSources,
  plans: Record<TrackKey, TrackRenderPlan>,
  work: Record<TrackKey, SpectrogramLaneWork>,
): void => {
  for (const key of allTrackKeys) {
    const plan = plans[key];
    if (plan.clearMissing) {
      residents[key] = {
        valid: false,
        source: undefined,
        sampleLength: 0,
        shownStamp: 0,
        baseColumn: 0,
      };
      continue;
    }
    if (plan.present) {
      residents[key] = {
        valid: hasVisibleWork(work[key]),
        source: samples[key],
        sampleLength: samples[key]?.length ?? 0,
        shownStamp: samples[key]?.readShownStamp() ?? 0,
        baseColumn: plan.baseColumn,
      };
    }
  }
};

export const isRenderNoop = (
  plans: Record<TrackKey, TrackRenderPlan>,
  lastPlans: Record<TrackKey, TrackRenderPlan> | undefined,
): boolean => {
  if (!lastPlans) {
    return false;
  }
  return allTrackKeys.every((key) => {
    const plan = plans[key];
    return (
      plan.ranges.length === 0 &&
      !plan.clearMissing &&
      !plan.remapAll &&
      plan.baseSlot === lastPlans[key].baseSlot &&
      plan.columnPhase === lastPlans[key].columnPhase
    );
  });
};
