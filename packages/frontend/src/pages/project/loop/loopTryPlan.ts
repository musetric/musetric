import { type api } from '@musetric/api';
import { type EngineState, type LoopTryPlan } from '@musetric/engine';
import { getRunUp, type RunUp } from '../count/runUp.js';
import { getSubtitleLoopEdges } from '../subtitle/subtitleLoopBands.js';
import { getWord } from './loopRange.js';

const maxFirstWordSeconds = 1;

type LoopTrySong = Pick<
  EngineState,
  'range' | 'metronomeBeats' | 'tempoRatio'
> & {
  subtitle: readonly api.subtitle.Segment[];
  sampleRate: number;
};

const getWordEdges = (song: LoopTrySong) => {
  const { subtitle, range, sampleRate } = song;
  return range && getSubtitleLoopEdges(subtitle, range, sampleRate);
};

export const getLoopRunUp = (song: LoopTrySong): RunUp | undefined => {
  const { subtitle, range, sampleRate, metronomeBeats, tempoRatio } = song;
  if (!range) {
    return undefined;
  }
  const from = range.fromFrame / sampleRate;
  const edges = getWordEdges(song);
  const first = edges ? getWord(subtitle, edges.first).start : from;
  const near = first >= from && first - from <= maxFirstWordSeconds;
  return getRunUp({
    beats: metronomeBeats,
    singAt: near ? first : from,
    startBefore: from,
    tempoRatio,
  });
};

export const getLoopTryPlan = (song: LoopTrySong): LoopTryPlan | undefined => {
  const { subtitle, range, sampleRate } = song;
  const runUp = getLoopRunUp(song);
  if (!range || !runUp) {
    return undefined;
  }
  const edges = getWordEdges(song);
  const sung = edges && getWord(subtitle, edges.last).end * sampleRate;
  return {
    startFrame: Math.round(runUp.beats[0] * sampleRate),
    singFrame: Math.round(runUp.singAt * sampleRate),
    sungFrame: Math.min(range.toFrame, Math.round(sung ?? range.toFrame)),
  };
};

export const getLoopWords = (song: LoopTrySong): string => {
  const edges = getWordEdges(song);
  if (!edges) {
    return '';
  }
  const { first, last } = edges;
  return song.subtitle
    .slice(first.segmentIndex, last.segmentIndex + 1)
    .flatMap((segment, index, segments) =>
      segment.words.slice(
        index === 0 ? first.wordIndex : 0,
        index === segments.length - 1
          ? last.wordIndex + 1
          : segment.words.length,
      ),
    )
    .map((word) => word.text)
    .join(' ');
};
