import { type api } from '@musetric/api';
import { type EngineState, type LoopTryPlan } from '@musetric/engine';
import { getRunUp, type RunUp } from '../count/runUp.js';
import { getSubtitleLoopEdges } from '../subtitle/subtitleLoopBands.js';

type SungLoop = Pick<EngineState, 'range'> & {
  subtitle: readonly api.subtitle.Segment[];
  sampleRate: number;
};

const getWordEdges = (song: SungLoop) => {
  const { subtitle, range, sampleRate } = song;
  return range && getSubtitleLoopEdges(subtitle, range, sampleRate);
};

type CountedLoop = Pick<
  EngineState,
  'range' | 'metronomeBeats' | 'tempoRatio'
> & {
  sampleRate: number;
};

export const getLoopRunUp = (song: CountedLoop): RunUp | undefined => {
  const { range, sampleRate, metronomeBeats, tempoRatio } = song;
  return (
    range &&
    getRunUp({
      beats: metronomeBeats,
      endsAt: range.fromFrame / sampleRate,
      tempoRatio,
    })
  );
};

export const getLoopTryPlan = (
  song: CountedLoop & SungLoop,
): LoopTryPlan | undefined => {
  const { subtitle, range, sampleRate } = song;
  const runUp = getLoopRunUp(song);
  if (!range || !runUp) {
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
    startFrame: Math.round(runUp.beats[0] * sampleRate),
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
