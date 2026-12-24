import { type api } from '@musetric/api';
import { type EngineRange } from '@musetric/engine';
import { getSubtitleLoopWordsKey } from './subtitleLoopBands.js';
import { getSubtitleActiveSegmentIndex } from './subtitleTiming.js';

export type SubtitlePlace = {
  pastCount: number;
  lit: boolean;
};

export const getSubtitlePlace = (
  subtitle: readonly api.subtitle.Segment[],
  playbackTime: number,
  range: EngineRange | undefined,
  sampleRate: number,
): SubtitlePlace => {
  const index = getSubtitleActiveSegmentIndex(subtitle, playbackTime);
  if (!range) {
    return { pastCount: index, lit: true };
  }
  const isLooped = (segment: api.subtitle.Segment) =>
    getSubtitleLoopWordsKey(segment, { range }, sampleRate) !== '';
  const first = subtitle.findIndex(isLooped);
  if (first < 0) {
    return { pastCount: index, lit: false };
  }
  const last = subtitle.findLastIndex(isLooped);
  return { pastCount: Math.min(last, Math.max(first, index)), lit: true };
};
