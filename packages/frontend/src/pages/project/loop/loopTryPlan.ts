import { type api } from '@musetric/api';
import {
  type EngineRange,
  type EngineState,
  type LoopTryPlan,
} from '@musetric/engine';
import { getRunUpStart, type RunUp } from '../count/runUp.js';
import { getSubtitleLoopEdges } from '../subtitle/subtitleLoopBands.js';

type SungLoop = Pick<EngineState, 'range'> & {
  subtitle: readonly api.subtitle.Segment[];
  sampleRate: number;
};

const getWordEdges = (song: SungLoop) => {
  const { subtitle, range, sampleRate } = song;
  return range && getSubtitleLoopEdges(subtitle, range, sampleRate);
};

type CountedLoop = Pick<EngineState, 'range' | 'tempoRatio'> & {
  sampleRate: number;
};

const getStartFrame = (song: CountedLoop & { range: EngineRange }): number => {
  const { range, sampleRate, tempoRatio } = song;
  const start = getRunUpStart(range.fromFrame / sampleRate, tempoRatio);
  return Math.round(start * sampleRate);
};

export const getLoopRunUp = (song: CountedLoop): RunUp | undefined => {
  const { range, sampleRate } = song;
  return (
    range && {
      from: getStartFrame({ ...song, range }) / sampleRate,
      to: range.fromFrame / sampleRate,
    }
  );
};

export const getLoopTryPlan = (
  song: CountedLoop & SungLoop,
): LoopTryPlan | undefined => {
  const { subtitle, range, sampleRate } = song;
  if (!range) {
    return undefined;
  }
  const lastWord = subtitle
    .flatMap((segment) => segment.words)
    .findLast(
      (word) =>
        word.start * sampleRate < range.toFrame &&
        word.end * sampleRate > range.fromFrame,
    );
  const sungFrame = lastWord && Math.round(lastWord.end * sampleRate);
  return {
    startFrame: getStartFrame({ ...song, range }),
    sungFrame: Math.min(range.toFrame, sungFrame ?? range.toFrame),
  };
};

export const getFirstLineOfLoop = (song: SungLoop): string => {
  const edges = getWordEdges(song);
  if (!edges) {
    return '';
  }
  const { first, last } = edges;
  const { words } = song.subtitle[first.segmentIndex];
  const oneLine = last.segmentIndex === first.segmentIndex;
  return words
    .slice(first.wordIndex, oneLine ? last.wordIndex + 1 : words.length)
    .map((word) => word.text)
    .join(' ');
};
