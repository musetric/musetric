import { type SpectrogramConfig } from '@musetric/spectrogram';
import { type SpectrogramViewWindow } from './protocol.cross.js';
import { createShownLanes, type ShownLanes } from './shownLanes.worker.js';

const spanMarginSeconds = 2;

type SpectrogramView = Pick<SpectrogramConfig, 'visibleTime' | 'playheadRatio'>;

export type ViewSpan = {
  from: number;
  to: number;
};

type LeadFrames = {
  missingFrames: (from: number, to: number) => number;
};

type RecordingFrames = {
  missingFrames: (span: ViewSpan) => number;
};

export type ViewWindowState = {
  remember: (config: Partial<SpectrogramConfig>) => void;
  filter: (patch: Partial<SpectrogramConfig>) => Partial<SpectrogramConfig>;
  set: (
    window: SpectrogramViewWindow | undefined,
  ) => Partial<SpectrogramView> | undefined;
  view: (frameIndex: number) => SpectrogramView | undefined;
  lanes: ShownLanes['read'];
  span: (frameIndex: number, marginSeconds?: number) => ViewSpan | undefined;
  keepLoopStart: (
    lead: LeadFrames | undefined,
    recording: RecordingFrames,
  ) => void;
};

export const createViewWindowState = (): ViewWindowState => {
  let window: SpectrogramViewWindow | undefined = undefined;
  let sampleRate = 0;
  let loopStart = -Infinity;
  const ownView: Partial<SpectrogramView> = {};
  const shownLanes = createShownLanes();

  const view = (frameIndex: number): SpectrogramView | undefined =>
    window && sampleRate > 0
      ? {
          visibleTime: window.frameCount / sampleRate,
          playheadRatio: (frameIndex - window.startFrame) / window.frameCount,
        }
      : undefined;

  const getSpan = (
    frameIndex: number,
    marginSeconds = spanMarginSeconds,
  ): ViewSpan | undefined => {
    const { visibleTime, playheadRatio } = view(frameIndex) ?? ownView;
    if (
      visibleTime === undefined ||
      playheadRatio === undefined ||
      sampleRate <= 0
    ) {
      return undefined;
    }
    const visible = visibleTime * sampleRate;
    const margin = marginSeconds * sampleRate;
    const from = frameIndex - visible * playheadRatio - margin;
    return { from, to: from + visible + 2 * margin };
  };

  return {
    remember: (config) => {
      shownLanes.remember(config);
      loopStart = config.litSpan?.fromFrame ?? loopStart;
      if (config.sampleRate !== undefined) {
        sampleRate = config.sampleRate;
      }
      if (config.visibleTime !== undefined) {
        ownView.visibleTime = config.visibleTime;
      }
      if (config.playheadRatio !== undefined) {
        ownView.playheadRatio = config.playheadRatio;
      }
    },
    filter: (patch) => {
      if (!window) {
        return patch;
      }
      const rest = { ...patch };
      delete rest.visibleTime;
      delete rest.playheadRatio;
      return rest;
    },
    set: (next) => {
      window = next;
      return next ? undefined : { ...ownView };
    },
    view,
    lanes: shownLanes.read,
    span: getSpan,
    keepLoopStart: (lead, recording) => {
      const span = loopStart < 0 ? undefined : getSpan(loopStart);
      if (span) {
        lead?.missingFrames(span.from, span.to);
        recording.missingFrames(span);
      }
    },
  };
};
